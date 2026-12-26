// A local stand-in for Google and the AI providers. All data is synthetic. It listens on loopback only.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

type Json = Record<string, unknown>;
type Faults = {
  quota: number;
  unavailable: number;
  revoked: boolean;
  accessLost: boolean;
  subject: string;
  noRefreshToken: boolean;
  guideClicks: number;
  missingAi: boolean;
  /** The newest day that has final data. */
  lastDay: string | null;
  /** Splits the reply into full pages and repeats the last row of the first one on the second, as ties can. */
  repeatRow: boolean;
  setup: boolean;
  fragment: boolean;
  delayMs: number;
};
const defaults: Faults = {
  quota: 0,
  unavailable: 0,
  revoked: false,
  accessLost: false,
  subject: "google-user-1",
  noRefreshToken: false,
  guideClicks: 70,
  missingAi: false,
  lastDay: null,
  repeatRow: false,
  setup: false,
  fragment: false,
  delayMs: 0,
};

const demo = readFileSync(join(import.meta.dirname, "demo/pages.csv"), "utf8")
  .trim()
  .split("\n")
  .slice(1)
  .map((line) => {
    const [window, scope, page, clicks, impressions] = line.split(",") as [string, string, string, string, string];
    return { window, scope, page, clicks: Number(clicks), impressions: Number(impressions) };
  });

async function read(request: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of request) body += chunk;
  return body;
}

export async function startFixtures(port = 0) {
  let faults = { ...defaults };
  const calls: { path: string; body: string }[] = [];
  const codes = new Map<string, { challenge: string; redirect: string; scope: string }>();

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const body = await read(request);
    const reply = (status: number, value: Json) =>
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    calls.push({ path: url.pathname, body });
    if (faults.delayMs) await new Promise((done) => setTimeout(done, faults.delayMs));

    if (url.pathname === "/google/auth") {
      const q = url.searchParams;
      const code = createHash("sha256").update(`${Math.random()}`).digest("hex");
      codes.set(code, { challenge: q.get("code_challenge") ?? "", redirect: q.get("redirect_uri") ?? "", scope: q.get("scope") ?? "" });
      const target = new URL(q.get("redirect_uri") ?? "");
      target.searchParams.set("code", code);
      target.searchParams.set("state", q.get("state") ?? "");
      return response.writeHead(302, { location: target.href }).end();
    }
    if (url.pathname === "/google/token") {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") === "authorization_code") {
        const saved = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const challenge = createHash("sha256")
          .update(form.get("code_verifier") ?? "")
          .digest("base64url");
        if (!saved || saved.challenge !== challenge || saved.redirect !== form.get("redirect_uri"))
          return reply(400, { error: "invalid_grant" });
        const claims = Buffer.from(
          JSON.stringify({ sub: faults.subject, aud: "fixture-client", iss: "https://accounts.google.com" }),
        ).toString("base64url");
        return reply(200, {
          access_token: "fixture-access",
          id_token: `e30.${claims}.x`,
          scope: saved.scope,
          ...(faults.noRefreshToken ? {} : { refresh_token: "fixture-refresh" }),
        });
      }
      if (faults.setup) return reply(401, { error: "invalid_client" });
      if (faults.revoked || form.get("refresh_token") !== "fixture-refresh") return reply(400, { error: "invalid_grant" });
      return reply(200, { access_token: "fixture-access", expires_in: 3600 });
    }
    if (url.pathname.startsWith("/google/")) {
      if (request.headers.authorization !== "Bearer fixture-access") return reply(401, { error: { status: "UNAUTHENTICATED" } });
      if (faults.quota > 0) {
        faults.quota--;
        return reply(403, { error: { errors: [{ reason: "quotaExceeded" }] } });
      }
      if (faults.unavailable > 0) {
        faults.unavailable--;
        return reply(503, {});
      }
      if (faults.accessLost) return reply(403, { error: { errors: [{ reason: "forbidden" }] } });
      if (url.pathname.endsWith("/sites")) {
        return reply(200, {
          siteEntry: [
            { siteUrl: "sc-domain:example.org", permissionLevel: "siteRestrictedUser" },
            { siteUrl: "sc-domain:other.test", permissionLevel: "siteUnverifiedUser" },
          ],
        });
      }
      if (url.pathname.endsWith("/accountSummaries")) {
        return reply(200, {
          accountSummaries: [
            { displayName: "Synthetic", propertySummaries: [{ property: "properties/1000", displayName: "Example site" }] },
          ],
        });
      }
      if (url.pathname.endsWith("/searchAnalytics/query")) return reply(200, searchAnalytics(JSON.parse(body), faults));
      if (url.pathname.endsWith(":runReport")) return reply(200, runReport(JSON.parse(body)));
    }
    if (url.pathname === "/control") {
      faults = { ...defaults, ...JSON.parse(body || "{}") };
      return reply(200, {});
    }
    const set = String(request.headers["x-fixture-set"] ?? "baseline");
    const provider = url.pathname.split("/")[1] ?? "";
    if (["openai", "anthropic", "gemini", "perplexity"].includes(provider)) {
      if (set === "limited") return reply(429, { error: { message: "slow down" } });
      if (provider === "perplexity" && set === "outage") return reply(400, { error: { message: "refused" } });
      if (provider === "perplexity" && set === "unclear") return request.socket.destroy();
      if (set === "malformed") return reply(200, { unexpected: true });
      return reply(200, aiAnswer(provider, set));
    }
    reply(404, {});
  });
  await new Promise<void>((ready) => server.listen(port, "127.0.0.1", ready));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    set: (next: Partial<Faults>) => {
      faults = { ...defaults, ...next };
    },
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(done);
      }),
  };
}

function searchAnalytics(
  q: { startDate: string; endDate: string; scope: string; dimensions: string[]; startRow?: number; rowLimit: number },
  faults: Faults,
): Json {
  if (faults.missingAi && q.scope === "generativeAi") return {};
  const days = (Date.parse(q.endDate) - Date.parse(q.startDate)) / 86_400_000 + 1;
  if (q.dimensions[0] === "date") {
    const rows = Array.from({ length: days }, (_, i) => ({
      keys: [new Date(Date.parse(q.startDate) + i * 86_400_000).toISOString().slice(0, 10)],
      clicks: q.scope === "overall" ? (days - i > 28 ? 9 : 7) : 1,
      impressions: q.scope === "overall" ? 100 : 10,
    })).filter((r) => !faults.lastDay || (r.keys[0] as string) <= faults.lastDay);
    return { rows, responseAggregationType: "byProperty" };
  }
  // The later of the two windows ends within the last week.
  const window = Date.now() - Date.parse(q.endDate) < 8 * 86_400_000 ? "current" : "previous";
  let rows = demo
    .filter((d) => d.window === window && d.scope === q.scope)
    .map((d) => {
      const clicks = window === "current" && d.scope === "overall" && d.page.endsWith("/guide") ? faults.guideClicks : d.clicks;
      return {
        keys: [d.page],
        clicks,
        impressions: d.impressions,
        ctr: d.impressions ? clicks / d.impressions : 0,
        ...(q.scope === "overall" ? { position: 4.5 } : {}),
      };
    });
  if (q.dimensions.length === 2) {
    rows = rows.flatMap((r) =>
      ["5k plan", "how long is each session", "beginner training"].map((query, i) => ({
        ...r,
        keys: [r.keys[0] as string, query],
        clicks: Math.floor(r.clicks / (4 + i)),
        impressions: Math.floor(r.impressions / (4 + i)),
      })),
    );
  }
  if (faults.fragment) rows = rows.flatMap((r) => [r, { ...r, keys: [`${r.keys[0]}#part`, ...r.keys.slice(1)] }]);
  if (faults.repeatRow && q.dimensions.length === 1) {
    const [first] = rows;
    if (!first) return {};
    // Tied rows with one click fill the first page; the real first row comes again on the second.
    const fill = Array.from({ length: q.rowLimit - rows.length }, (_, i) => ({
      ...first,
      keys: [`https://example.org/tied/${i}`],
      clicks: 1,
      impressions: 1000,
    }));
    return { rows: q.startRow ? [first] : [...rows, ...fill], responseAggregationType: "byPage" };
  }
  return { rows: rows.slice(q.startRow ?? 0, (q.startRow ?? 0) + q.rowLimit), responseAggregationType: "byPage" };
}

function runReport(q: { dateRanges: { endDate: string }[]; offset: string }): Json {
  const current = Date.now() - Date.parse(q.dateRanges[0]?.endDate ?? "") < 8 * 86_400_000;
  const rows = [
    ["/guide", current ? 40 : 58, current ? 4 : 6],
    ["/pricing", current ? 5 : 11, 1],
    ["(not set)", 3, 0],
  ].map(([page, sessions, events]) => ({
    dimensionValues: [{ value: String(page) }],
    metricValues: [{ value: String(sessions) }, { value: String(events) }],
  }));
  return { rows: rows.slice(Number(q.offset)), rowCount: rows.length, metadata: { timeZone: "Asia/Kolkata", currencyCode: "INR" } };
}

function aiAnswer(provider: string, set: string): Json {
  const own = { url: "https://www.example.org/guide", title: "Training guide" };
  const rival = { url: "https://acme.test/plans", title: "Acme plans" };
  if (set === "explanation") {
    return {
      id: "msg_x",
      model: "claude-haiku-5-5",
      stop_reason: "end_turn",
      usage: { input_tokens: 200, output_tokens: 60 },
      content: [
        {
          type: "text",
          text: JSON.stringify({ cause: "query_mix" }),
        },
      ],
    };
  }
  if (provider === "openai") {
    const text = "Example Run is a good choice for a first 5K. Example Run lists three sessions a week. Acme Run also has a plan.";
    return {
      id: "resp_1",
      status: "completed",
      model: "gpt-6.3-astra-2026-10-01",
      usage: { input_tokens: 900, output_tokens: 120 },
      output: [
        {
          type: "web_search_call",
          id: "ws_1",
          status: "completed",
          action: { type: "search", queries: ["5k plan"], sources: [own, rival] },
        },
        {
          type: "message",
          status: "completed",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text,
              annotations: [
                { type: "url_citation", start_index: 0, end_index: 40, ...own },
                { type: "url_citation", start_index: 45, end_index: 90, ...own },
              ],
            },
          ],
        },
      ],
    };
  }
  if (provider === "anthropic") {
    if (set === "search-failed") {
      return {
        id: "msg_2",
        model: "claude-opus-5-6",
        stop_reason: "end_turn",
        usage: {},
        content: [
          { type: "server_tool_use", id: "srv_1", name: "web_search", input: { query: "5k plan" } },
          {
            type: "web_search_tool_result",
            tool_use_id: "srv_1",
            content: { type: "web_search_tool_result_error", error_code: "unavailable" },
          },
          { type: "text", text: "I could not search, but Example Run is known." },
        ],
      };
    }
    return {
      id: "msg_1",
      model: "claude-opus-5-6",
      stop_reason: "end_turn",
      usage: { input_tokens: 800, output_tokens: 90, server_tool_use: { web_search_requests: 1 } },
      content: [
        { type: "server_tool_use", id: "srv_1", name: "web_search", input: { query: "5k plan" } },
        {
          type: "web_search_tool_result",
          tool_use_id: "srv_1",
          content: [
            { type: "web_search_result", ...own },
            { type: "web_search_result", ...rival },
          ],
        },
        {
          type: "text",
          text: "Acme Run publishes a plan.",
          citations: [{ type: "web_search_result_location", ...rival, cited_text: "A plan" }],
        },
        { type: "text", text: " Example Run has one too." },
      ],
    };
  }
  if (provider === "gemini") {
    return {
      responseId: "g_1",
      modelVersion: "gemini-3.8-flash",
      usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 40, totalTokenCount: 48 },
      candidates: [
        {
          index: 0,
          finishReason: "STOP",
          content: {
            role: "model",
            parts: [{ text: "thinking about Example Run", thought: true }, { text: "Many apps offer 5K plans, for example Acme Run." }],
          },
        },
      ],
    };
  }
  return {
    id: "resp_p",
    object: "response",
    status: "completed",
    model: "perplexity/sonar",
    error: null,
    output: [
      {
        type: "search_results",
        queries: ["5k plan"],
        results: [
          { id: 1, ...own },
          { id: 2, ...rival },
        ],
      },
      {
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "Example Run offers a plan.[1] See also [9].", annotations: [] }],
      },
    ],
    usage: { input_tokens: 700, output_tokens: 60, total_tokens: 760, cost: { currency: "USD", total_cost: 0.0025 } },
  };
}

export type Fixtures = Awaited<ReturnType<typeof startFixtures>>;

if (import.meta.filename === process.argv[1]) {
  const fixtures = await startFixtures(Number(process.env.FIXTURE_PORT ?? 3199));
  console.log(`Synthetic Google and AI providers on ${fixtures.url}`);
}
