// Measures import and read times with a large synthetic site, on a disposable database. Prints plain numbers, not claims.
import { join } from "node:path";
import { startFixtures } from "../tests/fixtures/server";
import { person, testDatabase } from "../tests/integration/database";
import { jobEnds, startWorker } from "../tests/integration/worker";
import { processEnv, root } from "./config";

const PAGES = Number(process.argv[2] ?? 12_500);
const [db, fixtures] = await Promise.all([testDatabase(), startFixtures()]);
Object.assign(process.env, processEnv("web", db.name), { FIXTURE_URL: fixtures.url });
const { closePools } = await import(join(root, "apps/web/src/server/db.ts"));
const imports = await import(join(root, "apps/web/src/server/ops/imports.ts"));
const worker = startWorker(db, fixtures.url);
try {
  const w = await db.workspace(person("ann"), "Large");
  for (let i = 0; i < 3; i++) await db.workspace(person(`other${i}`), `Other ${i}`);
  const t = { user: w.owner, org: w.org };
  const lines = ["window,scope,page,clicks,impressions"];
  for (let i = 0; i < PAGES; i++) {
    const page = `https://example.org/events/${i}/a-race-with-a-fairly-long-name`;
    const clicks = (i * 7919) % 500;
    lines.push(
      `previous,overall,${page},${clicks},${clicks * 12 + 5}`,
      `current,overall,${page},${(clicks * ((i % 7) + 4)) >> 3},${clicks * 11 + 5}`,
      `previous,generativeAi,${page},${clicks >> 3},${clicks}`,
      `current,generativeAi,${page},${clicks >> 4},${clicks}`,
    );
  }
  const csv = Buffer.from(lines.join("\n"));
  const periods = JSON.stringify({
    site: "https://example.org",
    label: "SYNTHETIC",
    property: "x",
    timezone: "America/Los_Angeles",
    type: "web",
    grain: "page",
    filters: "none",
    previous: ["2026-10-05", "2026-11-01"],
    current: ["2026-11-02", "2026-11-29"],
    final: true,
    coverage: "partial",
    exported: "2026-12-06",
    revision: "measure",
  });
  const began = performance.now();
  const { id, job } = await imports.uploadImport(t, w.project, periods, csv);
  const end = await jobEnds(db, job);
  if (end.status !== "succeeded") throw new Error(end.error_message ?? "import failed");
  console.log(
    `Import: ${(lines.length - 1).toLocaleString("en")} rows, ${(csv.length / 1e6).toFixed(1)} MB, ${Math.round(performance.now() - began)} ms from upload to published`,
  );
  await db.admin("analyze");
  const samples: number[] = [];
  for (let i = 0; i < 40; i++) {
    const s = performance.now();
    await imports.compare(t, w.project, id);
    samples.push(performance.now() - s);
  }
  const sorted = samples.slice().sort((a, b) => a - b);
  console.log(
    `Weekly review data, first 50 pages: first call ${Math.round(samples[0] ?? 0)} ms, p50 ${Math.round(sorted[19] ?? 0)} ms, p95 ${Math.round(sorted[37] ?? 0)} ms, 40 calls in a row`,
  );
} finally {
  await worker.stop();
  await closePools();
  await fixtures.close();
  await db.close();
}
