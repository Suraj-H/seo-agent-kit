import "server-only";
import pg from "pg";
import { env } from "./env";
import { AppError, toAppError } from "./errors";

// Dates are calendar days in a reporting zone, so they stay text. Counts above 2^53 are refused, not rounded.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error("A count is too large to show exactly");
  return n;
});
pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number);

function withPassword(address: string, password: string | undefined): string {
  if (!password) return address;
  const url = new URL(address);
  url.password = encodeURIComponent(password);
  return url.href;
}

const store = globalThis as unknown as { sakPools?: Record<string, pg.Pool> };
/** Kept on globalThis so development reloads do not open new pools. */
export function pool(name: "app" | "auth"): pg.Pool {
  store.sakPools ??= {};
  store.sakPools[name] ??= new pg.Pool(
    name === "app"
      ? { connectionString: withPassword(env().APP_DATABASE_URL, env().APP_DATABASE_PASSWORD), max: 10 }
      : { connectionString: withPassword(env().AUTH_DATABASE_URL, env().AUTH_DATABASE_PASSWORD), max: 5, options: "-c search_path=auth" },
  );
  return store.sakPools[name];
}
export async function closePools() {
  await Promise.all(Object.values(store.sakPools ?? {}).map((p) => p.end()));
  store.sakPools = undefined;
}

export type User = { id: string; email: string };
export type Tenant = { user: User; org: string };
export type Db = Pick<pg.PoolClient, "query">;

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isId = (value: string) => uuid.test(value);

/**
 * Runs one transaction as a verified user. The database derives the organisation from the user's
 * active membership, so a guessed organisation id gives an empty result, not access.
 */
export async function transaction<T>(
  user: User,
  org: string | null,
  run: (db: Db) => Promise<T>,
  isolation: "read committed" | "repeatable read" = "read committed",
): Promise<T> {
  if (org !== null && !isId(org)) throw new AppError("not_found", "This item was not found.");
  const client = await pool("app").connect();
  let broken: Error | undefined;
  try {
    await client.query(`begin isolation level ${isolation}`);
    await client.query(
      "select set_config('app.user_id', $1, true), set_config('app.user_email', $2, true), set_config('app.org_id', $3, true)",
      [user.id, user.email, org ?? ""],
    );
    if (org !== null) {
      const { rows } = await client.query("select app.org_id() org");
      if (!rows[0].org) throw new AppError("not_found", "This item was not found.");
    }
    const result = await run(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch((e: Error) => {
      broken = e;
    });
    throw toAppError(error) ?? error;
  } finally {
    client.release(broken);
  }
}
export const tenant = <T>(t: Tenant, run: (db: Db) => Promise<T>) => transaction(t.user, t.org, run);
/** Every read sees the same moment. Use it when a result combines several queries into one record. */
export const tenantSnapshot = <T>(t: Tenant, run: (db: Db) => Promise<T>) => transaction(t.user, t.org, run, "repeatable read");

export async function one<R>(db: Db, sql: string, values: unknown[] = []): Promise<R> {
  const { rows } = await db.query(sql, values);
  if (!rows[0]) throw new AppError("not_found", "This item was not found.");
  return rows[0] as R;
}
export async function many<R>(db: Db, sql: string, values: unknown[] = []): Promise<R[]> {
  return (await db.query(sql, values)).rows as R[];
}
export async function audit(db: Db, action: string, resource: string, project: string | null = null, detail: Record<string, unknown> = {}) {
  await db.query("select app.audit($1, $2, $3, $4)", [action, resource, JSON.stringify(detail), project]);
}
