import { randomBytes } from "node:crypto";
import pg from "pg";
import { bootstrap, databaseUrl, type Role, withClient } from "../../scripts/config";
import { migrate } from "../../scripts/migrate";

export type Person = { id: string; email: string };
export const person = (name: string): Person => ({ id: `user_${name}`, email: `${name}@example.test` });

/** A migrated, empty database that belongs to one test file. */
export async function testDatabase() {
  const name = `sak_test_${randomBytes(5).toString("hex")}`;
  await bootstrap(name);
  await migrate("auth", databaseUrl("auth_owner", name));
  await migrate("app", databaseUrl("app_owner", name));
  const pools = new Map<string, pg.Pool>();
  const pool = (role: Role, max = 4) => {
    const key = `${role}:${max}`;
    if (!pools.has(key)) pools.set(key, new pg.Pool({ connectionString: databaseUrl(role, name), max }));
    return pools.get(key) as pg.Pool;
  };
  /** Runs as the real web role with the same transaction-local context the web app sets. */
  async function as<T>(who: Person | null, org: string | null, run: (c: pg.PoolClient) => Promise<T>, max = 4): Promise<T> {
    const client = await pool("web_app", max).connect();
    try {
      await client.query("begin");
      await client.query(
        "select set_config('app.user_id', $1, true), set_config('app.user_email', $2, true), set_config('app.org_id', $3, true)",
        [who?.id ?? "", who?.email ?? "", org ?? ""],
      );
      const result = await run(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }
  async function workspace(owner: Person, label: string) {
    const org: string = await as(owner, null, async (c) => (await c.query("select app.create_organization($1) id", [label])).rows[0].id);
    const project: string = await as(
      owner,
      org,
      async (c) =>
        (
          await c.query("insert into app.projects (organization_id, name, created_by) values ($1, $2, $3) returning id", [
            org,
            label,
            owner.id,
          ])
        ).rows[0].id,
    );
    const site: string = await as(
      owner,
      org,
      async (c) =>
        (
          await c.query("insert into app.sites (organization_id, project_id, origin) values ($1, $2, 'https://example.org') returning id", [
            org,
            project,
          ])
        ).rows[0].id,
    );
    return { owner, org, project, site };
  }
  /** Full access, for arranging data and for checking what is really stored. */
  const admin = (sql: string, values: unknown[] = []) => pool("postgres").query(sql, values);
  async function close() {
    await Promise.all([...pools.values()].map((p) => p.end()));
    await withClient(databaseUrl("postgres", "postgres"), (c) => c.query(`drop database ${name} with (force)`));
  }
  return { name, pool, as, workspace, admin, close };
}
export type TestDatabase = Awaited<ReturnType<typeof testDatabase>>;
export type Workspace = Awaited<ReturnType<TestDatabase["workspace"]>>;

export const code = (wanted: string) => (error: { code?: string }) => error.code === wanted;
