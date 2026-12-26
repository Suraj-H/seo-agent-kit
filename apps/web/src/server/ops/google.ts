import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { audit, many, one, type Tenant, tenant, transaction, type User } from "../db";
import { env } from "../env";
import { AppError } from "../errors";
import { seal, unseal } from "../seal";

export type Provider = "gsc" | "ga4";
const scopes: Record<Provider, string> = {
  gsc: "https://www.googleapis.com/auth/webmasters.readonly",
  ga4: "https://www.googleapis.com/auth/analytics.readonly",
};
export type Connection = {
  id: string;
  provider: Provider;
  property: string | null;
  property_name: string | null;
  property_time_zone: string | null;
  state: string;
  last_synced_at: Date | null;
  available_properties: { id: string; name: string }[];
  generation: number;
  discovering: boolean;
};

const google = () => {
  const { BETTER_AUTH_URL, FIXTURE_URL, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, INTEGRATION_MODE } = env();
  const live = INTEGRATION_MODE === "live";
  return {
    authorize: live ? "https://accounts.google.com/o/oauth2/v2/auth" : `${FIXTURE_URL}/google/auth`,
    token: live ? "https://oauth2.googleapis.com/token" : `${FIXTURE_URL}/google/token`,
    clientId: live ? (GOOGLE_CLIENT_ID as string) : "fixture-client",
    clientSecret: live ? (GOOGLE_CLIENT_SECRET as string) : "fixture-secret",
    redirect: new URL("/api/google/callback", BETTER_AUTH_URL).href,
  };
};

export const listConnections = (t: Tenant, project: string) =>
  tenant(t, (db) =>
    many<Connection>(
      db,
      `select c.id, c.provider, c.property, c.property_name, c.property_time_zone, c.state, c.last_synced_at, c.available_properties, c.generation,
     exists (select from app.jobs j where j.connection_id = c.id and j.kind = 'google_properties' and j.status in ('queued', 'running')) discovering
   from app.connections c where c.project_id = $1 order by c.provider desc`,
      [project],
    ),
  );

/** Returns the Google address to visit. The state is stored as a hash and works once, for this user only. */
export async function startConnect(t: Tenant, project: string, provider: Provider): Promise<string> {
  const g = google();
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  await tenant(t, async (db) => {
    const site = await one<{ id: string }>(
      db,
      "select s.id from app.sites s join app.projects p on p.id = s.project_id where s.project_id = $1 and p.archived_at is null order by s.created_at, s.id limit 1",
      [project],
    );
    await db.query("select app.start_oauth($1, $2, $3, $4, $5)", [state, project, site.id, provider, seal(verifier, state)]);
  });
  const url = new URL(g.authorize);
  url.search = new URLSearchParams({
    client_id: g.clientId,
    redirect_uri: g.redirect,
    response_type: "code",
    scope: `openid ${scopes[provider]}`,
    state,
    access_type: "offline",
    prompt: "consent select_account",
    include_granted_scopes: "false",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return url.href;
}

type Taken = { organization_id: string | null; project_id: string; site_id: string; provider: Provider; sealed_verifier: Buffer };
const tokenReply = z.object({ refresh_token: z.string().min(1).optional(), id_token: z.string(), scope: z.string() });

export async function finishConnect(user: User, params: URLSearchParams): Promise<{ org: string; project: string }> {
  const g = google();
  const state = params.get("state") ?? "";
  // This commits before anything else, so the state is spent even when a later step fails.
  const taken = await transaction(
    user,
    null,
    async (db) => (await db.query("select * from app.take_oauth($1)", [state])).rows[0] as Taken | undefined,
  );
  if (!taken?.organization_id) throw new AppError("invalid", "This Google sign-in link has expired or was already used. Start again.");
  if (!params.get("code")) throw new AppError("forbidden", "Google access was not granted.");
  const response = await fetch(g.token, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: params.get("code") ?? "",
      redirect_uri: g.redirect,
      client_id: g.clientId,
      client_secret: g.clientSecret,
      code_verifier: unseal(taken.sealed_verifier, state),
    }),
  }).catch(() => null);
  const reply = tokenReply.safeParse(await response?.json().catch(() => null));
  if (!response?.ok || !reply.success) throw new AppError("unavailable", "Google did not complete the connection. Start again.");
  if (!reply.data.scope.split(" ").includes(scopes[taken.provider]))
    throw new AppError("forbidden", "The read-only permission was not granted. Start again and keep it selected.");
  if (!reply.data.refresh_token)
    throw new AppError("forbidden", "Google did not grant offline access. Remove this app in your Google account, then connect again.");
  const refresh = reply.data.refresh_token;
  // The token came directly from Google over TLS, so its claims need no separate signature check.
  const claims = z
    .object({ sub: z.string().min(1), aud: z.literal(g.clientId) })
    .parse(JSON.parse(Buffer.from(reply.data.id_token.split(".")[1] ?? "", "base64url").toString()));
  const t: Tenant = { user, org: taken.organization_id };
  await tenant(t, async (db) => {
    const existing = await many<{ id: string }>(db, "select id from app.connections where site_id = $1 and provider = $2", [
      taken.site_id,
      taken.provider,
    ]);
    const id = existing[0]?.id ?? randomUUID();
    await db.query("select app.save_connection($1, $2, $3, $4, $5, $6, $7, $8)", [
      taken.project_id,
      taken.site_id,
      taken.provider,
      reply.data.scope.split(" "),
      claims.sub,
      id,
      seal(refresh, id),
      env().TOKEN_KEY_REFERENCE,
    ]);
  });
  return { org: t.org, project: taken.project_id };
}

export const selectProperty = (t: Tenant, project: string, connection: string, property: string) =>
  tenant(t, async (db) => {
    await one(db, "select id from app.connections where id = $1 and project_id = $2", [connection, project]);
    await db.query("select app.select_property($1, $2)", [connection, property]);
  });
export const disconnect = (t: Tenant, project: string, connection: string) =>
  tenant(t, async (db) => {
    await one(db, "select id from app.connections where id = $1 and project_id = $2", [connection, project]);
    await db.query("select app.disconnect($1)", [connection]);
  });
export const syncNow = (t: Tenant, project: string, connection: string) =>
  tenant(t, async (db) => {
    const c = await one<{ generation: number; state: string }>(
      db,
      "select c.generation, c.state from app.connections c join app.projects p on p.id = c.project_id where c.id = $1 and c.project_id = $2 and p.archived_at is null",
      [connection, project],
    );
    if (c.state !== "active") throw new AppError("conflict", "Choose a property before syncing.");
    const { id } = await one<{ id: string }>(
      db,
      "insert into app.jobs (organization_id, project_id, kind, dedupe_key, connection_id, connection_generation, created_by) values ($1, $2, 'google_sync', $3, $6, $4, $5) returning id",
      [t.org, project, connection, c.generation, t.user.id, connection],
    ).catch((error) => {
      if (error.code === "23505") throw new AppError("conflict", "A sync is already waiting or running.");
      throw error;
    });
    await audit(db, "connection.sync", connection, project);
    return id;
  });
