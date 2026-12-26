// Local use only. Lets the app on this machine read real Google data with service account keys that already have
// read-only access, before a Google OAuth client exists. It stands where the fixtures stand, so the app runs its normal
// connect and sync code. It forwards four read requests and nothing else, and has no AI providers.
// Keys: GSC_KEY_FILE and GA4_KEY_FILE, or ~/.config/gsc/sa.json and ~/.config/ga4/sa.json.
import { createHash, createHmac, createSign, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { secrets } from "./config";

const kinds = {
  gsc: {
    scope: "https://www.googleapis.com/auth/webmasters.readonly",
    file: process.env.GSC_KEY_FILE ?? join(homedir(), ".config/gsc/sa.json"),
  },
  ga4: {
    scope: "https://www.googleapis.com/auth/analytics.readonly",
    file: process.env.GA4_KEY_FILE ?? join(homedir(), ".config/ga4/sa.json"),
  },
} as const;
type Kind = keyof typeof kinds;

const routes: { method: string; path: RegExp; kind: Kind; target: string; prefix: string }[] = [
  {
    method: "GET",
    path: /^\/google\/webmasters\/v3\/sites$/,
    kind: "gsc",
    prefix: "/google/webmasters/v3",
    target: "https://www.googleapis.com/webmasters/v3",
  },
  {
    method: "POST",
    path: /^\/google\/webmasters\/v3\/sites\/[\w%.-]+\/searchAnalytics\/query$/,
    kind: "gsc",
    prefix: "/google/webmasters/v3",
    target: "https://www.googleapis.com/webmasters/v3",
  },
  {
    method: "GET",
    path: /^\/google\/admin\/accountSummaries$/,
    kind: "ga4",
    prefix: "/google/admin",
    target: "https://analyticsadmin.googleapis.com/v1beta",
  },
  {
    method: "POST",
    path: /^\/google\/data\/properties\/\d+:runReport$/,
    kind: "ga4",
    prefix: "/google/data",
    target: "https://analyticsdata.googleapis.com/v1beta",
  },
];

const cached = new Map<Kind, { token: string; until: number }>();
/** A real Google token for one hour. It stays in this process: the app only ever holds a local one. */
export async function googleToken(kind: Kind): Promise<string> {
  const saved = cached.get(kind);
  if (saved && saved.until > Date.now()) return saved.token;
  const key = JSON.parse(readFileSync(kinds[kind].file, "utf8")) as { client_email: string; private_key: string };
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const audience = "https://oauth2.googleapis.com/token";
  const claims = { iss: key.client_email, scope: kinds[kind].scope, aud: audience, iat: now, exp: now + 3600 };
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claims)}`;
  const assertion = `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(key.private_key, "base64url")}`;
  const response = await fetch(audience, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  const reply = (await response.json()) as { access_token?: string };
  if (!response.ok || !reply.access_token) throw new Error(`Google refused the ${kind} key: ${response.status}`);
  cached.set(kind, { token: reply.access_token, until: Date.now() + 50 * 60_000 });
  return reply.access_token;
}

export async function startGoogle(port = 0) {
  // Stable across restarts, because the app stores the refresh token. Other programs on this machine cannot guess them.
  const derive = (name: string) => createHmac("sha256", Buffer.from(secrets().tokenKey, "base64")).update(name).digest("base64url");
  const [access, refresh] = [derive("google-readonly access"), derive("google-readonly refresh")];
  const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const codes = new Map<string, { challenge: string; redirect: string; scope: string }>();

  const server = createServer(async (request, response) => {
    const reply = (status: number, value: object) =>
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      let body = "";
      for await (const chunk of request) body += chunk;

      if (url.pathname === "/google/auth") {
        const q = url.searchParams;
        const redirect = new URL(q.get("redirect_uri") ?? "");
        if (redirect.hostname !== "localhost") return reply(400, { error: "invalid_request" });
        const code = randomBytes(32).toString("base64url");
        codes.set(code, { challenge: q.get("code_challenge") ?? "", redirect: redirect.href, scope: q.get("scope") ?? "" });
        redirect.searchParams.set("code", code);
        redirect.searchParams.set("state", q.get("state") ?? "");
        return response.writeHead(302, { location: redirect.href }).end();
      }
      if (url.pathname === "/google/token") {
        const form = new URLSearchParams(body);
        if (form.get("grant_type") === "refresh_token")
          return same(form.get("refresh_token") ?? "", refresh)
            ? reply(200, { access_token: access, expires_in: 3600 })
            : reply(400, { error: "invalid_grant" });
        const code = form.get("code") ?? "";
        const saved = codes.get(code);
        codes.delete(code);
        const challenge = createHash("sha256")
          .update(form.get("code_verifier") ?? "")
          .digest("base64url");
        if (!saved || saved.challenge !== challenge || saved.redirect !== form.get("redirect_uri"))
          return reply(400, { error: "invalid_grant" });
        const claims = Buffer.from(JSON.stringify({ sub: "local-service-account", aud: "fixture-client" })).toString("base64url");
        return reply(200, { access_token: access, refresh_token: refresh, id_token: `e30.${claims}.x`, scope: saved.scope });
      }
      if (!same(request.headers.authorization ?? "", `Bearer ${access}`)) return reply(401, { error: { status: "UNAUTHENTICATED" } });
      const route = routes.find((r) => r.method === request.method && r.path.test(url.pathname));
      if (!route) return reply(404, { error: "Only the four read requests are forwarded." });
      const answer = await fetch(`${route.target}${url.pathname.slice(route.prefix.length)}${url.search}`, {
        method: route.method,
        redirect: "error",
        signal: AbortSignal.timeout(60_000),
        headers: { authorization: `Bearer ${await googleToken(route.kind)}`, "content-type": "application/json" },
        ...(route.method === "POST" ? { body } : {}),
      });
      response.writeHead(answer.status, { "content-type": "application/json" }).end(Buffer.from(await answer.arrayBuffer()));
    } catch (error) {
      console.error(`Google link: ${(error as Error).message}`);
      reply(502, { error: "The local Google link failed." });
    }
  });
  await new Promise<void>((done, fail) => server.once("error", fail).listen(port, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}
