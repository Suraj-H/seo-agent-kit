import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { databaseUrl, root, withClient } from "./config";

/** Applies each SQL file once, in name order, as the schema owner. An edited applied file is an error. */
export async function migrate(schema: "auth" | "app", url: string): Promise<number> {
  const directory = join(root, "db", schema);
  const files = readdirSync(directory)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  return withClient(url, async (c) => {
    await c.query("select pg_advisory_lock(hashtext('sak_migrations'))");
    await c.query(`create table if not exists ${schema}.schema_migrations
      (name text primary key, sha256 text not null, applied_at timestamptz not null default now())`);
    const applied = new Map<string, string>(
      (await c.query(`select name, sha256 from ${schema}.schema_migrations`)).rows.map((r) => [r.name, r.sha256]),
    );
    let count = 0;
    for (const name of files) {
      const sql = readFileSync(join(directory, name), "utf8");
      const sha256 = createHash("sha256").update(sql).digest("hex");
      const previous = applied.get(name);
      if (previous === sha256) continue;
      if (previous) throw new Error(`${schema}/${name} changed after it was applied. Add a new migration instead.`);
      await c.query("begin");
      try {
        await c.query(`set local search_path = ${schema}, pg_temp`);
        await c.query(sql);
        await c.query(`insert into ${schema}.schema_migrations (name, sha256) values ($1, $2)`, [name, sha256]);
        await c.query("commit");
      } catch (error) {
        await c.query("rollback");
        throw new Error(`Migration ${schema}/${name} failed and was rolled back: ${(error as Error).message}`, { cause: error });
      }
      count += 1;
    }
    return count;
  });
}

if (import.meta.filename === process.argv[1]) {
  const auth = await migrate("auth", process.env.AUTH_MIGRATOR_DATABASE_URL ?? databaseUrl("auth_owner", "sak_dev"));
  const app = await migrate("app", process.env.APP_MIGRATOR_DATABASE_URL ?? databaseUrl("app_owner", "sak_dev"));
  console.log(`Migrations applied: auth ${auth}, app ${app}. Nothing pending.`);
}
