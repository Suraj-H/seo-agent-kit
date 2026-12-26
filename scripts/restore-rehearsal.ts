// Rehearses a restore on two disposable local clusters. It never touches the development database.
// It copies a stopped cluster, which is close to how a storage snapshot restores. It does not prove RDS recovery.
import assert from "node:assert/strict";
import { chmodSync, cpSync, rmSync } from "node:fs";
import { join } from "node:path";
import { bootstrap, databaseUrl, localDir, withClient } from "./config";
import { migrate } from "./migrate";
import { deletions, reapplyDeletions } from "./operator";
import { start, stop } from "./postgres";

const [source, restored] = [join(localDir, "rehearsal-source"), join(localDir, "rehearsal-restored")];
const [sourcePort, restoredPort] = [54330, 54331];
const name = "sak_rehearsal";
const admin = <T>(port: number, sql: string, values: unknown[] = []) =>
  withClient(databaseUrl("postgres", name, port), async (c) => (await c.query(sql, values)).rows as T[]);
const clean = async () => {
  await stop(source);
  await stop(restored);
  for (const d of [source, restored]) rmSync(d, { recursive: true, force: true });
};

await clean();
try {
  await start(source, sourcePort);
  await bootstrap(name, sourcePort);
  for (const schema of ["auth", "app"] as const) await migrate(schema, databaseUrl(`${schema}_owner`, name, sourcePort));
  await admin(
    sourcePort,
    `do $$ declare o uuid; p uuid; begin
    for i in 1..3 loop
      perform set_config('app.user_id', 'user_' || i, true), set_config('app.user_email', i || '@example.test', true);
      o := app.create_organization('Org ' || i);
      for j in 1..2 loop
        insert into app.projects (organization_id, name, created_by) values (o, 'Project ' || j, 'user') returning id into p;
        insert into app.sites (organization_id, project_id, origin) values (o, p, 'https://example.org');
      end loop;
    end loop; end $$`,
  );
  const counts =
    "select (select count(*)::int from app.organizations) organizations, (select count(*)::int from app.projects) projects, (select count(*)::int from app.sites) sites, (select count(*)::int from app.memberships) memberships";
  const atBackup = (await admin(sourcePort, counts))[0];
  await stop(source);
  cpSync(source, restored, { recursive: true });
  chmodSync(restored, 0o700); // PostgreSQL refuses a data folder that others can read.

  // After the backup, a customer deletes a project. The restore must not bring it back.
  await start(source, sourcePort);
  const [victim] = await admin<{ id: string }>(sourcePort, "select id from app.projects order by id limit 1");
  await admin(sourcePort, "select app.reapply_deletions(array[$1]::uuid[])", [victim?.id]);
  // One person deletes their organisation and account.
  await admin(sourcePort, "delete from app.projects where organization_id = (select id from app.organizations where name = 'Org 3')");
  await withClient(databaseUrl("web_app", name, sourcePort), async (c) => {
    const [org] = await admin<{ id: string }>(sourcePort, "select id from app.organizations where name = 'Org 3'");
    await c.query("begin");
    await c.query(
      "select set_config('app.user_id', 'user_3', true), set_config('app.user_email', '3@example.test', true), set_config('app.org_id', $1, true)",
      [org?.id],
    );
    await c.query("select app.delete_organization()");
    await c.query("select app.forget_member()");
    await c.query("commit");
  });
  const saved = await withClient(databaseUrl("app_owner", name, sourcePort), deletions);

  const began = performance.now();
  await start(restored, restoredPort);
  assert.deepEqual((await admin(restoredPort, counts))[0], atBackup, "the restored rows match the backup");
  await withClient(databaseUrl("app_owner", name, restoredPort), (app) =>
    withClient(databaseUrl("auth_owner", name, restoredPort), (auth) => reapplyDeletions(app, auth, saved)),
  );
  assert.equal(
    (await admin(restoredPort, "select 1 from app.projects where id = $1", [victim?.id])).length,
    0,
    "the deleted project stays deleted",
  );
  assert.equal((await admin(restoredPort, "select 1 from app.organizations where name = 'Org 3'")).length, 0, "so does the organisation");
  assert.equal((await admin(restoredPort, "select 1 from app.memberships where user_id = 'user_3'")).length, 0, "and the account's access");
  for (const schema of ["auth", "app"] as const)
    assert.equal(await migrate(schema, databaseUrl(`${schema}_owner`, name, restoredPort)), 0, "no migration is pending");
  await withClient(databaseUrl("web_app", name, restoredPort), async (c) => {
    assert.equal((await c.query("select id from app.projects")).rowCount, 0, "row security still closes unknown access");
    const [org] = await admin<{ id: string }>(restoredPort, "select id from app.organizations where name = 'Org 2'");
    await c.query("begin");
    await c.query("select set_config('app.user_id', 'user_2', true), set_config('app.org_id', $1, true)", [org?.id]);
    assert.equal((await c.query("select id from app.projects")).rowCount, 2, "a member reads their own projects");
    await c.query("rollback");
  });
  console.log(
    `Restore rehearsal passed in ${((performance.now() - began) / 1000).toFixed(1)} s for ${JSON.stringify(atBackup)}. This is a small synthetic database.`,
  );
} finally {
  await clean();
}
