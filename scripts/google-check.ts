// Connects a disposable workspace to one real website through the app's own code, then asks Google the same questions
// directly and compares. It needs the read-only keys described in google-readonly.ts. The database is deleted at the end.
// Usage: pnpm google:check https://www.example.org sc-domain:example.org properties/123
import { join } from "node:path";
import { person, testDatabase } from "../tests/integration/database";
import { jobEnds, startWorker, until } from "../tests/integration/worker";
import { processEnv, root } from "./config";
import { googleToken, startGoogle } from "./google-readonly";

const [origin, searchConsole, analytics] = process.argv.slice(2);
if (!origin || !searchConsole || !analytics) throw new Error("Use: pnpm google:check ORIGIN SEARCH_CONSOLE_PROPERTY GA4_PROPERTY");
const [db, google] = await Promise.all([testDatabase(), startGoogle()]);
Object.assign(process.env, processEnv("web", db.name), { FIXTURE_URL: google.url });
const { closePools } = await import(join(root, "apps/web/src/server/db.ts"));
const ops = await import(join(root, "apps/web/src/server/ops/google.ts"));
const imports = await import(join(root, "apps/web/src/server/ops/imports.ts"));
const worker = startWorker(db, google.url, { FIXTURE_IS_REAL_GOOGLE: "true" });

type Connection = { id: string; provider: string; available_properties: { id: string }[] };
let failed = 0;
const same = (what: string, stored: number, direct: number) => {
  if (stored !== direct) failed++;
  console.log(`${stored === direct ? "same     " : "DIFFERENT"} ${what}: app ${stored}, Google ${direct}`);
};
const ask = async (kind: "gsc" | "ga4", url: string, body: object) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${await googleToken(kind)}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Google answered ${response.status}`);
  return response.json();
};
try {
  const w = await db.workspace(person("live"), "Google check");
  await db.admin("update app.sites set origin = $1 where id = $2", [origin, w.site]);
  const t = { user: w.owner, org: w.org };
  for (const [provider, property] of [
    ["gsc", searchConsole],
    ["ga4", analytics],
  ] as const) {
    const back = new URL(
      (await fetch(await ops.startConnect(t, w.project, provider), { redirect: "manual" })).headers.get("location") as string,
    );
    await ops.finishConnect(w.owner, back.searchParams);
    const connection = await until(
      `${provider} properties`,
      async () =>
        (await ops.listConnections(t, w.project)).find((c: Connection) => c.provider === provider && c.available_properties.length) as
          | Connection
          | undefined,
      60_000,
    );
    console.log(`${provider}: ${connection.available_properties.length} properties offered`);
    await ops.selectProperty(t, w.project, connection.id, property);
    const began = performance.now();
    // Selecting a property may already have queued the first sync.
    const queued = await db.admin("select id from app.jobs where connection_id = $1 and kind = 'google_sync' and finished_at is null", [
      connection.id,
    ]);
    const job = queued.rows[0]?.id ?? (await ops.syncNow(t, w.project, connection.id));
    const end = await until(
      `${provider} sync`,
      async () => {
        const { rows } = await db.admin("select finished_at from app.jobs where id = $1 and finished_at is not null", [job]);
        return rows[0] && jobEnds(db, job);
      },
      600_000,
    );
    if (end.status !== "succeeded") throw new Error(`${provider} sync: ${end.status} ${end.error_code} ${end.error_message}`);
    console.log(`${provider}: synced in ${((performance.now() - began) / 1000).toFixed(1)} s, attempts ${end.attempts}`);
  }
  const rows = await db.admin(
    "select id, source, label, notes, time_zone, previous_start::text ps, previous_end::text pe, current_start::text cs, current_end::text ce from app.imports where state = 'published' order by source",
  );
  for (const i of rows.rows) {
    console.log(`\n${i.source} ${i.label}, ${i.time_zone}, ${i.ps} to ${i.pe} and ${i.cs} to ${i.ce}`);
    for (const note of i.notes) console.log(`note: ${note}`);
    const windows = [
      ["previous", i.ps, i.pe],
      ["current", i.cs, i.ce],
    ] as const;
    if (i.source === "gsc_api") {
      const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(searchConsole)}/searchAnalytics/query`;
      for (const [period, startDate, endDate] of windows) {
        for (const scope of ["overall", "generativeAi"]) {
          const stored = await db.admin(
            "select coalesce(sum(clicks), 0)::int clicks, coalesce(sum(impressions), 0)::int impressions, count(*)::int days from app.property_totals where import_id = $1 and scope = $2 and day between $3 and $4",
            [i.id, scope, startDate, endDate],
          );
          const direct = await ask("gsc", url, { startDate, endDate, scope, type: "web", dataState: "final" });
          same(`${period} ${scope} property clicks`, stored.rows[0].clicks, direct.rows?.[0]?.clicks ?? 0);
          same(`${period} ${scope} property impressions`, stored.rows[0].impressions, direct.rows?.[0]?.impressions ?? 0);
        }
        const top = await db.admin(
          "select page, clicks::int from app.page_facts where import_id = $1 and scope = 'overall' and period = $2 order by clicks desc, page limit 3",
          [i.id, period],
        );
        for (const { page, clicks } of top.rows) {
          const filters = [{ dimension: "page", operator: "equals", expression: page }];
          const direct = await ask("gsc", url, {
            startDate,
            endDate,
            type: "web",
            dataState: "final",
            dimensions: ["page"],
            dimensionFilterGroups: [{ filters }],
          });
          same(`${period} ${page}`, clicks, direct.rows?.[0]?.clicks ?? 0);
        }
      }
      const began = performance.now();
      const review = await imports.compare(t, w.project, i.id);
      console.log(
        `Weekly review: ${review.summary.pages} pages, ${review.summary.declines} declines, ${review.summary.excluded} cannot be compared, ${Math.round(performance.now() - began)} ms`,
      );
    } else {
      const filter = (fieldName: string, value: string) => ({ filter: { fieldName, stringFilter: { matchType: "EXACT", value } } });
      for (const [period, startDate, endDate] of windows) {
        const stored = await db.admin(
          "select coalesce(sum(sessions), 0)::int sessions from app.ga4_facts where import_id = $1 and period = $2",
          [i.id, period],
        );
        const direct = await ask("ga4", `https://analyticsdata.googleapis.com/v1beta/${analytics}:runReport`, {
          dateRanges: [{ startDate, endDate }],
          metrics: [{ name: "sessions" }],
          dimensionFilter: {
            andGroup: {
              expressions: [
                filter("sessionSource", "google"),
                filter("sessionMedium", "organic"),
                filter("hostName", new URL(origin).hostname),
              ],
            },
          },
        });
        // Landing pages that cannot be used are left out, so the app may hold fewer sessions than the total.
        console.log(
          `${period} organic sessions: app ${stored.rows[0].sessions}, Google ${direct.rows?.[0]?.metricValues?.[0]?.value ?? 0}`,
        );
      }
    }
  }
  const counts = await db.admin(
    "select (select count(*)::int from app.page_facts) pages, (select count(*)::int from app.query_facts) queries, (select count(*)::int from app.ga4_facts) landing_pages",
  );
  console.log(`\nStored rows: ${JSON.stringify(counts.rows[0])}`);
} catch (error) {
  failed++;
  console.error((error as Error).message);
  console.error(worker.log().slice(-2000));
} finally {
  await worker.stop();
  await closePools();
  await google.close();
  await db.close();
}
process.exit(failed ? 1 : 0);
