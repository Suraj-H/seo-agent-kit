import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { code, person, type TestDatabase, testDatabase, type Workspace } from "./database";

let db: TestDatabase;
let a: Workspace;
let b: Workspace;
const [ann, bob, eve, vic] = ["ann", "bob", "eve", "vic"].map(person);
const DENIED = "42501";

before(async () => {
  db = await testDatabase();
  a = await db.workspace(ann!, "Org A");
  b = await db.workspace(bob!, "Org B");
  await db.admin(
    "insert into app.memberships (organization_id, user_id, email, role) values ($1, $2, $3, 'editor'), ($1, $4, $5, 'viewer')",
    [a.org, eve!.id, eve!.email, vic!.id, vic!.email],
  );
  // One row in every tenant table that has no required parent beyond the project, for both organisations.
  for (const w of [a, b]) {
    await db.admin("insert into app.brands (organization_id, project_id, name, is_own) values ($1, $2, 'Brand', true)", [w.org, w.project]);
    await db.admin(
      "insert into app.jobs (organization_id, project_id, kind, dedupe_key, created_by) values ($1, $2, 'import', 'x', 'test')",
      [w.org, w.project],
    );
  }
});
after(() => db.close());

test("runtime roles own nothing and cannot bypass row security", async () => {
  const roles = await db.admin("select rolname, rolsuper, rolbypassrls from pg_roles where rolname in ('web_app', 'web_auth', 'worker')");
  assert.equal(roles.rowCount, 3);
  for (const r of roles.rows) assert.deepEqual([r.rolsuper, r.rolbypassrls], [false, false], r.rolname);
  const owned = await db.admin("select relname from pg_class where pg_get_userbyid(relowner) in ('web_app', 'web_auth', 'worker')");
  assert.deepEqual(owned.rows, []);
});

test("every application table has row security, except the two global registers", async () => {
  const open = await db.admin(
    `select relname from pg_class where relnamespace = 'app'::regnamespace and relkind = 'r' and not relrowsecurity order by 1`,
  );
  assert.deepEqual(
    open.rows.map((r) => r.relname),
    ["plans", "provider_modes"],
  );
});

test("every security definer function pins its search path and is closed to public", async () => {
  const found = await db.admin(`select proname, proconfig, has_function_privilege('web_auth', oid, 'execute') as open
    from pg_proc where pronamespace = 'app'::regnamespace and prosecdef`);
  assert.ok(found.rowCount! > 20);
  for (const f of found.rows) {
    assert.deepEqual(f.proconfig, ["search_path=app, pg_temp"], f.proname);
    assert.equal(f.open, false, `${f.proname} is callable by an unrelated role`);
  }
});

test("each role reaches only its own schema", async () => {
  await assert.rejects(db.pool("web_app").query('select * from auth."user"'), code(DENIED));
  await assert.rejects(db.pool("worker").query('select * from auth."session"'), code(DENIED));
  await assert.rejects(db.pool("web_auth").query("select * from app.projects"), code(DENIED));
  await assert.rejects(db.pool("web_app").query("select * from app.connection_credentials"), code(DENIED));
});

test("without context every tenant table looks empty", async () => {
  const tables =
    await db.admin(`select c.relname from pg_class c join pg_attribute t on t.attrelid = c.oid and t.attname = 'organization_id'
    where c.relnamespace = 'app'::regnamespace and c.relkind = 'r' and has_table_privilege('web_app', c.oid, 'select')`);
  assert.ok(tables.rowCount! > 25);
  for (const { relname } of tables.rows) {
    for (const [who, org] of [
      [null, null],
      [null, a.org],
      [bob!, null],
      [bob!, a.org],
    ] as const) {
      const rows = await db.as(who, org, (c) => c.query(`select organization_id from app.${relname}`));
      assert.ok(
        rows.rows.every((r) => who && r.organization_id === b.org),
        `${relname} leaked`,
      );
    }
  }
});

test("a member sees only the selected organisation", async () => {
  for (const [w, who] of [
    [a, ann!],
    [b, bob!],
  ] as const) {
    const rows = await db.as(who, w.org, (c) => c.query("select id from app.projects"));
    assert.deepEqual(rows.rows, [{ id: w.project }]);
  }
});

test("writes into another organisation are refused", async () => {
  await assert.rejects(
    db.as(ann!, a.org, (c) =>
      c.query("insert into app.brands (organization_id, project_id, name, is_own) values ($1, $2, 'X', false)", [b.org, b.project]),
    ),
    code(DENIED),
  );
  const changed = await db.as(ann!, a.org, (c) => c.query("update app.projects set name = 'stolen' where id = $1", [b.project]));
  assert.equal(changed.rowCount, 0);
  const names = await db.admin("select name from app.projects where id = $1", [b.project]);
  assert.equal(names.rows[0].name, "Org B");
});

test("a valid project id from another organisation or project cannot be linked", async () => {
  const link = (org: string, project: string, site: string) =>
    db.as(ann!, a.org, (c) =>
      c.query(
        "insert into app.questions (organization_id, project_id, site_id, text, page, origin, created_by) values ($1, $2, $3, 'Why run?', 'https://example.org/', 'manual', 'x')",
        [org, project, site],
      ),
    );
  await assert.rejects(link(a.org, a.project, b.site), code("23503"));
  await assert.rejects(link(a.org, b.project, a.site), code("23503"));
  const second = await db.as(ann!, a.org, (c) =>
    c.query("insert into app.projects (organization_id, name, created_by) values ($1, 'Second', $2) returning id", [a.org, ann!.id]),
  );
  await assert.rejects(link(a.org, second.rows[0].id, a.site), code("23503"));
});

test("a viewer reads but cannot write, and an editor cannot manage people", async () => {
  assert.equal((await db.as(vic!, a.org, (c) => c.query("select id from app.brands"))).rowCount, 1);
  await assert.rejects(
    db.as(vic!, a.org, (c) =>
      c.query("insert into app.brands (organization_id, project_id, name, is_own) values ($1, $2, 'V', false)", [a.org, a.project]),
    ),
    code(DENIED),
  );
  await assert.rejects(
    db.as(eve!, a.org, (c) => c.query("select app.change_member($1, 'viewer', 'active')", [ann!.id])),
    code(DENIED),
  );
  await assert.rejects(
    db.as(eve!, a.org, (c) => c.query("update app.memberships set role = 'owner'")),
    code(DENIED),
  );
  assert.equal((await db.as(eve!, a.org, (c) => c.query("select id from app.audit_log"))).rowCount, 0);
});

test("one pooled connection never carries context to the next user, even after an error", async () => {
  const first = await db.as(
    ann!,
    a.org,
    async (c) => (await c.query("select pg_backend_pid() pid, count(*)::int n from app.projects")).rows[0],
    1,
  );
  assert.ok(first.n >= 1);
  await assert.rejects(db.as(ann!, a.org, (c) => c.query("select 1/0"), 1));
  const next = await db.as(
    null,
    null,
    async (c) => (await c.query("select pg_backend_pid() pid, (select count(*)::int from app.projects) n, app.org_id() org")).rows[0],
    1,
  );
  assert.deepEqual(next, { pid: first.pid, n: 0, org: null });
});

test("a removed member loses access inside an already open transaction", async () => {
  const zed = person("zed");
  await db.admin("insert into app.memberships (organization_id, user_id, email, role) values ($1, $2, $3, 'editor')", [
    a.org,
    zed.id,
    zed.email,
  ]);
  await db.as(zed, a.org, async (c) => {
    assert.ok((await c.query("select id from app.projects")).rowCount);
    await db.as(ann!, a.org, (owner) => owner.query("select app.change_member($1, 'editor', 'removed')", [zed.id]));
    assert.equal((await c.query("select id from app.projects")).rowCount, 0);
  });
});

test("two owners removing each other at the same time leave one owner", async () => {
  const [o1, o2] = [person("o1"), person("o2")];
  const { org } = await db.workspace(o1, "Race");
  await db.admin("insert into app.memberships (organization_id, user_id, email, role) values ($1, $2, $3, 'owner')", [
    org,
    o2.id,
    o2.email,
  ]);
  const results = await Promise.allSettled([
    db.as(o1, org, (c) => c.query("select app.change_member($1, 'viewer', 'active')", [o2.id])),
    db.as(o2, org, (c) => c.query("select app.change_member($1, 'viewer', 'active')", [o1.id])),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const owners = await db.admin(
    "select count(*)::int n from app.memberships where organization_id = $1 and role = 'owner' and status = 'active'",
    [org],
  );
  assert.equal(owners.rows[0].n, 1);
  const last = await db.admin("select user_id from app.memberships where organization_id = $1 and role = 'owner'", [org]);
  const owner = last.rows[0].user_id === o1.id ? o1 : o2;
  await assert.rejects(
    db.as(owner, org, (c) => c.query("select app.change_member($1, 'owner', 'removed')", [owner.id])),
    code("SAK02"),
  );
});

test("a removed member comes back only through an invitation", async () => {
  const [boss, gone] = [person("boss"), person("gone")];
  const { org } = await db.workspace(boss, "Return");
  await db.admin("insert into app.memberships (organization_id, user_id, email, role) values ($1, $2, $3, 'editor')", [
    org,
    gone.id,
    gone.email,
  ]);
  const change = (status: string) => db.as(boss, org, (c) => c.query("select app.change_member($1, 'owner', $2)", [gone.id, status]));
  await change("removed");
  await assert.rejects(change("active"), code("P0002"));
});

test("an only owner can delete the empty organisation and then the account, and nothing personal stays", async () => {
  const [solo, mate] = [person("solo"), person("mate")];
  const { org, project } = await db.workspace(solo, "Solo");
  const shared = await db.workspace(mate, "Shared");
  await db.admin("insert into app.memberships (organization_id, user_id, email, role) values ($1, $2, $3, 'owner')", [
    shared.org,
    solo.id,
    solo.email,
  ]);
  await db.admin(
    "insert into app.invitations (organization_id, email, role, token_hash, invited_by) values ($1, $2, 'viewer', sha256('solo'), 'x')",
    [shared.org, solo.email],
  );
  await db.admin(
    `insert into app.connections (organization_id, project_id, site_id, provider, scopes, google_subject, property, state, connected_by)
     values ($1, $2, $3, 'gsc', '{}', 's', 'p', 'active', $4)`,
    [shared.org, shared.project, shared.site, solo.id],
  );
  const forget = () => db.as(solo, null, (c) => c.query("select app.forget_member()"));
  const remove = (who = solo) => db.as(who, org, (c) => c.query("select app.delete_organization()"));
  await assert.rejects(forget(), code("SAK02"));
  await assert.rejects(remove(mate), code("42501"));
  await assert.rejects(remove(), code("SAK15"), "projects are deleted first, by their own job");
  await db.admin("delete from app.projects where id = $1", [project]);
  await remove();
  await forget();
  const left = await db.admin(
    `select (select count(*) from app.memberships where email = $1) + (select count(*) from app.invitations where email = $1)
       + (select count(*) from app.audit_log where resource = $1) n, (select state from app.connections where connected_by = $2) state,
       (select count(*) from app.identity_tombstones where id in ($2, $3)) tombstones`,
    [solo.email, solo.id, org],
  );
  assert.deepEqual(left.rows, [{ n: "0", state: "disconnected", tombstones: "2" }]);
});

test("a delete never reaches another organisation's rows", async () => {
  const [a, b] = [await db.workspace(person("dela"), "A"), await db.workspace(person("delb"), "B")];
  await db.admin(
    "insert into app.questions (organization_id, project_id, site_id, text, page, origin, created_by) values ($1, $2, $3, 'Why so?', 'https://example.org/', 'manual', 'x')",
    [b.org, b.project, b.site],
  );
  const removed = await db.as(a.owner, a.org, (c) => c.query("delete from app.questions where project_id = $1", [b.project]));
  assert.equal(removed.rowCount, 0);
  assert.equal((await db.admin("select 1 from app.questions where project_id = $1", [b.project])).rowCount, 1);
});

test("an invitation works once, for the invited verified address, before it expires", async () => {
  const guest = person("guest");
  const invite = async (token: string) =>
    db.as(ann!, a.org, (c) =>
      c.query(
        "insert into app.invitations (organization_id, email, role, token_hash, invited_by) values ($1, $2, 'viewer', sha256($3), $4) returning id",
        [a.org, guest.email, Buffer.from(token), ann!.id],
      ),
    );
  const accept = (who: typeof guest, token: string) =>
    db.as(who, null, (c) => c.query("select app.accept_invitation($1)", [Buffer.from(token)]));

  await invite("one");
  await assert.rejects(invite("again"), code("23505"));
  await assert.rejects(accept(bob!, "one"), code("SAK01"));
  const race = await Promise.allSettled([accept(guest, "one"), accept(guest, "one")]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);

  await db.admin("update app.memberships set status = 'removed' where user_id = $1", [guest.id]);
  await invite("two");
  await db.admin("update app.invitations set expires_at = now() - interval '1 second' where token_hash = sha256('two')");
  await assert.rejects(accept(guest, "two"), code("SAK01"));
  await assert.rejects(
    db.as(ann!, a.org, (c) =>
      c.query(
        "insert into app.invitations (organization_id, email, role, token_hash, invited_by) values ($1, 'x@example.test', 'owner', sha256('z'), 'x')",
        [a.org],
      ),
    ),
    code("23514"),
  );
});

test("creating an organisation needs a verified identity and always creates its owner", async () => {
  await assert.rejects(
    db.as(null, null, (c) => c.query("select app.create_organization('Nobody')")),
    code(DENIED),
  );
  const orphans = await db.admin(
    "select o.id from app.organizations o where not exists (select from app.memberships m where m.organization_id = o.id and m.role = 'owner')",
  );
  assert.deepEqual(orphans.rows, []);
});

test("the project limit holds when the last place is requested twice at once", async () => {
  const kim = person("kim");
  const { org } = await db.workspace(kim, "Limits");
  const add = () =>
    db.as(kim, org, (c) => c.query("insert into app.projects (organization_id, name, created_by) values ($1, 'P', $2)", [org, kim.id]));
  const results = await Promise.allSettled([add(), add(), add()]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
});
