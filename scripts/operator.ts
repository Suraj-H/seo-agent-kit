// Reviewed operator commands for the migration task, which is the only one with the schema owner's password.
//   deletions                      print what was deleted, as JSON. Save it outside the database.
//   reapply-deletions '<JSON>'     after a restore, delete the same things again
//   settle <reservation key> <cost in millionths of a dollar>    close an unclear charge. 0 means it was not charged.
import { pathToFileURL } from "node:url";
import type pg from "pg";
import { withClient } from "./config";

export type Deletions = { projects: string[]; accounts: string[]; organizations: string[] };

export async function deletions(app: pg.Client): Promise<Deletions> {
  const { rows } = await app.query(
    `select (select coalesce(jsonb_agg(project_id), '[]') from app.deletion_tombstones) projects,
       (select coalesce(jsonb_agg(id), '[]') from app.identity_tombstones where kind = 'account') accounts,
       (select coalesce(jsonb_agg(id), '[]') from app.identity_tombstones where kind = 'organization') organizations`,
  );
  return rows[0];
}
export async function reapplyDeletions(app: pg.Client, auth: pg.Client, d: Deletions): Promise<void> {
  await app.query("select app.reapply_deletions($1::uuid[])", [d.projects]);
  await app.query("select app.reapply_identity_deletions($1::text[], $2::uuid[])", [d.accounts, d.organizations]);
  await auth.query('delete from auth."user" where id = any($1)', [d.accounts]);
}
export async function settle(app: pg.Client, key: string, micros: number): Promise<number> {
  if (!Number.isSafeInteger(micros) || micros < 0) throw new Error("The cost must be a whole number of millionths of a dollar");
  const { rowCount } = await app.query(
    `update app.usage_reservations set state = case when $2::bigint = 0 then 'released' else 'settled' end, actual = $2
     where key = $1 and meter = 'provider_cost_micros' and state = 'uncertain'`,
    [key, micros],
  );
  return rowCount ?? 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { ownerAddress } = await import("./deployed");
  const [command, first, second] = process.argv.slice(2);
  await withClient(ownerAddress("app_owner"), async (app) => {
    if (command === "deletions") console.log(JSON.stringify(await deletions(app)));
    else if (command === "reapply-deletions" && first) {
      await withClient(ownerAddress("auth_owner"), (auth) => reapplyDeletions(app, auth, JSON.parse(first) as Deletions));
      console.log("Deletions applied");
    } else if (command === "settle" && first && second) {
      if ((await settle(app, first, Number(second))) !== 1) throw new Error("There is no unclear charge with this key");
      console.log("Charge settled");
    } else throw new Error("Use: deletions | reapply-deletions '<JSON>' | settle <key> <micros>");
  });
}
