import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import pg from "pg";

export const root = resolve(import.meta.dirname, "..");
export const localDir = join(root, ".local");
export const port = 54329;
const roles = ["postgres", "auth_owner", "app_owner", "web_auth", "web_app", "worker"] as const;
export type Role = (typeof roles)[number];

type Secrets = { roles: Record<Role, string>; betterAuthSecret: string; tokenKey: string };

/** Random per-checkout secrets, readable by the current user only. */
export function secrets(): Secrets {
  const file = join(localDir, "secrets.json");
  if (!existsSync(file)) {
    mkdirSync(localDir, { recursive: true, mode: 0o700 });
    const value: Secrets = {
      roles: Object.fromEntries(roles.map((r) => [r, randomBytes(24).toString("hex")])) as Secrets["roles"],
      betterAuthSecret: randomBytes(32).toString("base64"),
      tokenKey: randomBytes(32).toString("base64"),
    };
    writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
  }
  return JSON.parse(readFileSync(file, "utf8"));
}

export function databaseUrl(role: Role, database: string, onPort = port): string {
  // A deployment supplies its own URLs. Local work derives them from the generated secrets.
  return `postgres://${role}:${secrets().roles[role]}@127.0.0.1:${onPort}/${database}`;
}

export async function withClient<T>(url: string, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/**
 * Creates roles, schemas and grants for one database. Safe to repeat. The administrator needs
 * CREATEROLE and CREATEDB only, because a managed PostgreSQL service gives no superuser.
 */
export async function bootstrapWith(url: (database: string) => string, database: string, passwords: Record<string, string>): Promise<void> {
  await withClient(url("postgres"), async (admin) => {
    // Roles belong to the whole cluster, so two runs must not create or alter them at the same time.
    await admin.query("select pg_advisory_lock(hashtext('sak_bootstrap'))");
    const found = await admin.query("select 1 from pg_database where datname = $1", [database]);
    if (!found.rowCount) await admin.query(`create database ${pg.escapeIdentifier(database)}`);
    await withClient(url(database), async (c) => {
      for (const role of roles.slice(1)) {
        if (!passwords[role]) throw new Error(`No password was given for ${role}`);
        await c.query("select set_config($1, $2, false)", [`bootstrap.${role}`, passwords[role]]);
      }
      await c.query(readFileSync(join(root, "db/bootstrap/roles.sql"), "utf8"));
    });
  });
}
export const bootstrap = (database: string, onPort = port) =>
  bootstrapWith((d) => databaseUrl("postgres", d, onPort), database, secrets().roles);

export function processEnv(name: "web" | "worker", database: string): Record<string, string> {
  const s = secrets();
  const shared = { APP_ENV: "local", INTEGRATION_MODE: "fixture", ALLOW_PAID_CALLS: "false" };
  if (name === "worker") {
    return { ...shared, WORKER_DATABASE_URL: databaseUrl("worker", database), TOKEN_KEY: s.tokenKey };
  }
  return {
    ...shared,
    BETTER_AUTH_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: s.betterAuthSecret,
    AUTH_DATABASE_URL: databaseUrl("web_auth", database),
    APP_DATABASE_URL: databaseUrl("web_app", database),
    TOKEN_KEY: s.tokenKey,
    MAIL_SINK_DIR: join(localDir, "mail"),
  };
}
