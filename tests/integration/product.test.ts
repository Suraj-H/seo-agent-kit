import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Tenant } from "../../apps/web/src/server/db";
import { processEnv, root } from "../../scripts/config";
import { type Fixtures, startFixtures } from "../fixtures/server";
import { person, type TestDatabase, testDatabase, type Workspace } from "./database";
import { jobEnds, startWorker, until } from "./worker";

// The real operations, the real worker program and real PostgreSQL. Only the vendors are synthetic.
let db: TestDatabase;
let w: Workspace;
let other: Workspace;
let fixtures: Fixtures;
let worker: ReturnType<typeof startWorker>;
let t: Tenant;
let stranger: Tenant;
const ops = {} as {
  db: typeof import("../../apps/web/src/server/db");
  imports: typeof import("../../apps/web/src/server/ops/imports");
  reviews: typeof import("../../apps/web/src/server/ops/reviews");
  content: typeof import("../../apps/web/src/server/ops/content");
  google: typeof import("../../apps/web/src/server/ops/google");
  vis: typeof import("../../apps/web/src/server/ops/visibility");
  recs: typeof import("../../apps/web/src/server/ops/recommendations");
  reports: typeof import("../../apps/web/src/server/ops/reports");
  ws: typeof import("../../apps/web/src/server/ops/workspace");
};
const file = (name: string) => readFileSync(join(root, "tests/fixtures/demo", name), "utf8");
const [periods, pages] = [file("periods.json"), file("pages.csv")];
const guide = "https://example.org/guide";
const kind = (wanted: string) => (e: { kind?: string }) => e.kind === wanted;
const key = () => crypto.randomUUID();
const facts = async (id: string) => Number((await db.admin("select count(*) n from app.page_facts where import_id = $1", [id])).rows[0].n);
const stateOf = async (id: string) => (await db.admin("select state, notes, revision from app.imports where id = $1", [id])).rows[0];

before(async () => {
  [db, fixtures] = await Promise.all([testDatabase(), startFixtures()]);
  Object.assign(process.env, processEnv("web", db.name), { FIXTURE_URL: fixtures.url });
  const base = "../../apps/web/src/server";
  [ops.db, ops.imports, ops.reviews, ops.content, ops.google, ops.vis, ops.recs, ops.reports, ops.ws] = await Promise.all([
    import(`${base}/db`),
    import(`${base}/ops/imports`),
    import(`${base}/ops/reviews`),
    import(`${base}/ops/content`),
    import(`${base}/ops/google`),
    import(`${base}/ops/visibility`),
    import(`${base}/ops/recommendations`),
    import(`${base}/ops/reports`),
    import(`${base}/ops/workspace`),
  ]);
  w = await db.workspace(person("ann"), "Main");
  other = await db.workspace(person("bob"), "Other");
  t = { user: w.owner, org: w.org };
  stranger = { user: other.owner, org: other.org };
  worker = startWorker(db, fixtures.url);
});
after(async () => {
  await worker?.stop();
  for (const line of worker
    ?.log()
    .split("\n")
    .filter((l) => l.includes("database:")) ?? [])
    console.error(line);
  await ops.db?.closePools();
  await fixtures?.close();
  await db?.close();
});

const upload = async (manifest = periods, csv = pages) => {
  const result = await ops.imports.uploadImport(t, w.project, manifest, Buffer.from(csv));
  return { ...result, end: result.job ? await jobEnds(db, result.job) : null };
};

test("the demo import gives exactly the kit's expected result", async () => {
  const { id, end } = await upload();
  assert.equal(end?.status, "succeeded");
  const result = await ops.imports.compare(t, w.project, id);
  const expected = JSON.parse(file("expected.json")).pages as Record<
    string,
    { clicks: number; impressions: number; row: number; ctr: number } | null | string | number
  >[];
  const side = (s: unknown) => {
    const v = s as { clicks: number; impressions: number; row: number } | null;
    return v && { clicks: v.clicks, impressions: v.impressions, row: v.row };
  };
  assert.deepEqual(
    result?.rows,
    expected.map((p) => ({
      page: p.page,
      previous: side(p.previous),
      current: side(p.current),
      aiPrevious: side(p.ai_previous),
      aiCurrent: side(p.ai_current),
      loss: p.loss,
      status: p.status,
    })),
  );
  assert.deepEqual(result?.summary, { pages: 5, declines: 2, excluded: 2 });
});

test("the same upload twice, even at the same time, adds nothing", async () => {
  const before = await db.admin("select count(*) n from app.page_facts");
  const again = await Promise.all([upload(), upload()]);
  assert.equal(new Set(again.map((r) => r.id)).size, 1);
  assert.deepEqual(
    again.map((r) => r.job),
    [null, null],
  );
  assert.deepEqual((await db.admin("select count(*) n from app.page_facts")).rows, before.rows);
});

test("a correction replaces the visible revision, and a bad file does not", async () => {
  const first = (await ops.imports.compare(t, w.project))!.source.id;
  const fixed = await upload(periods, pages.replace("guide,70,1000", "guide,75,1000"));
  assert.equal((await stateOf(first)).state, "superseded");
  assert.equal(await facts(first), 10, "the old revision keeps its rows");
  const bad = await upload(periods, `${pages.trim()}\nprevious,overall,${guide},1,1\n`);
  assert.deepEqual([bad.end?.status, bad.end?.error_code], ["failed", "invalid_input"]);
  assert.match((await stateOf(bad.id)).notes[0], /repeats a page/);
  assert.equal(await facts(bad.id), 0);
  assert.equal((await ops.imports.compare(t, w.project))!.source.id, fixed.id);
  const back = await upload();
  assert.equal((await ops.imports.compare(t, w.project))!.source.id, back.id, "returning to the first content is a new revision");
  assert.equal((await stateOf(back.id)).revision, 4);
});

test("a file for another site, zone or window is refused before it is stored", async () => {
  const change = (patch: object) => JSON.stringify({ ...JSON.parse(periods), ...patch });
  for (const patch of [
    { site: "https://other.test" },
    { timezone: "UTC" },
    { current: ["2026-11-03", "2026-11-30"] },
    { current: ["2026-11-02", "2026-11-28"] },
    { exported: "2026-11-29" },
    { final: false },
    { grain: "query" },
    { extra: 1 },
  ]) {
    await assert.rejects(ops.imports.uploadImport(t, w.project, change(patch), Buffer.from(pages)), JSON.stringify(patch));
  }
});

test("another organisation cannot read or use this project's data", async () => {
  const id = (await ops.imports.compare(t, w.project))!.source.id;
  await assert.rejects(ops.imports.compare(stranger, w.project, id), kind("not_found"));
  await assert.rejects(ops.imports.compare({ user: stranger.user, org: w.org }, w.project, id), kind("not_found"));
  await assert.rejects(ops.imports.uploadImport(stranger, w.project, periods, Buffer.from(pages)), kind("not_found"));
  await assert.rejects(ops.reviews.getPageReview(stranger, other.project, id, guide), kind("not_found"));
  assert.deepEqual(await ops.imports.listImports(stranger, w.project), []);
});

const review = (extra: object) => ({
  requestKey: key(),
  page: guide,
  expectedVersion: 0,
  answerStatus: "unknown",
  alternativeExplanation: "The search mix may differ.",
  decision: "hold",
  reason: "Check the duration first.",
  ...extra,
});

test("a review goes from hold to publication to an honest outcome", async () => {
  const importId = (await ops.imports.compare(t, w.project))!.source.id;
  const snapshot = await ops.content.addSnapshot(t, w.project, {
    page: guide,
    capturedOn: "2026-11-29",
    mediaType: "text/plain",
    rendering: "source_only",
    body: file("snapshot.txt"),
  });
  await until("the snapshot", async () => (await ops.content.getSnapshot(t, w.project, snapshot)).snapshot.rule_version);

  const first = review({ importId });
  assert.deepEqual(
    await ops.reviews.saveReview(t, w.project, first),
    await ops.reviews.saveReview(t, w.project, first),
    "a repeated form gives the same result",
  );
  await assert.rejects(ops.reviews.saveReview(t, w.project, { ...first, reason: "Different" }), kind("conflict"));
  await assert.rejects(ops.reviews.saveReview(t, w.project, review({ importId })), kind("conflict"), "a stale form is refused");

  const edit = {
    importId,
    expectedVersion: 1,
    decision: "approve_edit",
    proposedEdit: "State the duration.",
    measure: "clicks",
    guardrail: "Key events do not fall.",
    followUpOn: "2027-01-10",
    snapshotId: snapshot,
  };
  await assert.rejects(ops.reviews.saveReview(t, w.project, review({ ...edit, guardrail: "" })));
  await assert.rejects(
    ops.reviews.saveReview(t, w.project, review({ ...edit, answerStatus: "partial", passage: "Each session is 30 minutes." })),
    kind("invalid"),
    "an invented passage is refused",
  );
  await assert.rejects(
    ops.reviews.saveReview(t, w.project, review({ ...edit, answerStatus: "missing" })),
    kind("invalid"),
    "an incomplete page cannot prove a gap",
  );
  const { id } = await ops.reviews.saveReview(
    t,
    w.project,
    review({ ...edit, answerStatus: "partial", passage: "The plan allows three sessions each week." }),
  );

  const publish = (version: number, publishedAt = "2026-12-01T10:00:00Z") =>
    ops.reviews.recordPublication(t, w.project, { requestKey: key(), reviewId: id, version, publishedAt, contentVersion: "cms-41" });
  await assert.rejects(publish(1), kind("conflict"), "a held version cannot be published");
  await assert.rejects(publish(2, new Date(Date.now() + 86_400_000).toISOString()), kind("invalid"));
  const publication = await publish(2);
  const outcome = (extra: object) =>
    ops.reviews.recordOutcome(t, w.project, {
      requestKey: key(),
      publicationId: publication.id,
      followUpImportId: "",
      limitations: "Only 20 days have passed.",
      ...extra,
    });
  await assert.rejects(outcome({ result: "improved" }), kind("invalid"));
  await assert.rejects(
    outcome({ result: "improved", followUpImportId: importId }),
    kind("invalid"),
    "a window from before the edit is not a follow-up",
  );
  await outcome({ result: "insufficient_evidence" });

  const page = await ops.reviews.getPageReview(t, w.project, importId, guide);
  assert.deepEqual(
    page.versions.map((v) => v.decision),
    ["approve_edit", "hold"],
  );
  assert.match(page.versions[0]!.observation, /100 clicks from 1000 impressions \(source row 2\)/);
  assert.equal(page.outcomes[0]!.result, "insufficient_evidence");
  await assert.rejects(
    db.as(w.owner, w.org, (c) => c.query("update app.review_versions set reason = 'x'")),
    { code: "42501" },
  );
});

test("question coverage counts only reviewed evidence", async () => {
  const html = "<html><head><title>Guide</title></head><body><h1>Guide</h1><p>Rest one day.</p></body></html>";
  const full = await ops.content.addSnapshot(t, w.project, {
    page: guide,
    capturedOn: "2026-12-01",
    mediaType: "text/html",
    rendering: "complete",
    body: html,
  });
  await until("the snapshot", async () => (await ops.content.getSnapshot(t, w.project, full)).snapshot.rule_version);
  const ask = (text: string) => ops.content.addQuestion(t, w.project, { text, page: guide });
  const [q1, q2] = [await ask("How long is a session?"), await ask("How often should I rest?")];
  await ask("Is it free?");
  await ops.content.answerQuestion(t, w.project, { questionId: q1, snapshotId: full, status: "missing" });
  await ops.content.answerQuestion(t, w.project, { questionId: q2, snapshotId: full, status: "covered", passage: "Rest one day." });
  assert.deepEqual(ops.content.coverage(await ops.content.listQuestions(t, w.project)), {
    covered: 1,
    partial: 0,
    missing: 1,
    unknown: 0,
    unreviewed: 1,
    evaluated: 2,
    share: 0.5,
  });
  assert.equal(ops.content.coverage([{ status: null }]).share, null);
});

const property = (provider: "gsc" | "ga4") =>
  ops.google.listConnections(t, w.project).then((list) => list.find((c) => c.provider === provider));
async function connect(provider: "gsc" | "ga4") {
  const url = await ops.google.startConnect(t, w.project, provider);
  const back = new URL((await fetch(url, { redirect: "manual" })).headers.get("location")!);
  await ops.google.finishConnect(w.owner, back.searchParams);
  await until("properties", async () => (await property(provider))?.available_properties.length);
  return back.searchParams;
}

test("Google sign-in state works once, for one user, with read-only scopes", async () => {
  const url = new URL(await ops.google.startConnect(t, w.project, "gsc"));
  assert.equal(url.searchParams.get("scope"), "openid https://www.googleapis.com/auth/webmasters.readonly");
  const back = new URL((await fetch(url, { redirect: "manual" })).headers.get("location")!);
  await assert.rejects(ops.google.finishConnect(other.owner, back.searchParams), kind("invalid"));
  await assert.rejects(ops.google.finishConnect(w.owner, back.searchParams), kind("invalid"), "a wrong user also spends the state");
  fixtures.set({ noRefreshToken: true });
  await assert.rejects(connect("gsc"), kind("forbidden"));
  fixtures.set({});
  const used = await connect("gsc");
  await assert.rejects(ops.google.finishConnect(w.owner, used), kind("invalid"));
  const stored = await db.admin("select encode(sealed, 'escape') s from app.connection_credentials");
  assert.ok(!stored.rows[0].s.includes("fixture-refresh"));
});

const sync = async (provider: "gsc" | "ga4") => jobEnds(db, await ops.google.syncNow(t, w.project, (await property(provider))!.id));

test("only a listed property can be chosen, and a sync keeps each scope apart", async () => {
  const c = (await property("gsc"))!;
  assert.deepEqual(
    c.available_properties.map((p) => p.id),
    ["sc-domain:example.org"],
    "unverified sites are left out",
  );
  await assert.rejects(ops.google.selectProperty(t, w.project, c.id, "sc-domain:other.test"), kind("not_found"));
  await assert.rejects(ops.google.syncNow(t, w.project, c.id), kind("conflict"));
  await ops.google.selectProperty(t, w.project, c.id, "sc-domain:example.org");
  assert.equal((await sync("gsc")).status, "succeeded");
  const result = (await ops.imports.compare(t, w.project))!;
  assert.deepEqual([result.source.source, result.source.label, result.source.coverage], ["gsc_api", "SYNTHETIC", "partial"]);
  assert.equal(result.rows[0]!.loss, 30);
  const totals = (await ops.imports.propertyTotals(t, result.source.id))!;
  assert.equal(totals.filter((d) => d.scope === "overall").length, 56);
});

test("an unchanged sync adds no revision and a corrected one does", async () => {
  const id = (await ops.imports.compare(t, w.project))!.source.id;
  await sync("gsc");
  assert.equal((await ops.imports.compare(t, w.project))!.source.id, id);
  fixtures.set({ guideClicks: 60 });
  await sync("gsc");
  const corrected = (await ops.imports.compare(t, w.project))!;
  assert.deepEqual([corrected.rows[0]!.loss, corrected.source.revision], [40, 2]);
});

test("Analytics sessions stay whole next to several queries", async () => {
  await connect("ga4");
  await ops.google.selectProperty(t, w.project, (await property("ga4"))!.id, "properties/1000");
  assert.equal((await sync("ga4")).status, "succeeded");
  const source = (await ops.imports.compare(t, w.project))!.source;
  const page = await ops.reviews.getPageReview(t, w.project, source.id, guide);
  assert.equal(page.queries.length, 3);
  assert.deepEqual(page.sessions?.current, { sessions: 40, key_events: 4 });
  assert.equal(page.sessions?.source.time_zone, "Asia/Kolkata");
  assert.match(page.sessions!.source.notes.join(), /no usable landing page/);
});

test("quota, outage and lost access keep the last good data", async () => {
  const id = (await ops.imports.compare(t, w.project))!.source.id;
  const c = (await property("gsc"))!.id;
  fixtures.set({ quota: 1, guideClicks: 50 });
  const job = await ops.google.syncNow(t, w.project, c);
  const waiting = await until(
    "the retry",
    async () =>
      (
        await db.admin(
          "select status, error_code, extract(epoch from run_after - now()) wait from app.jobs where id = $1 and error_code is not null",
          [job],
        )
      ).rows[0],
  );
  assert.deepEqual([waiting.status, waiting.error_code], ["queued", "google_quota"]);
  assert.ok(Number(waiting.wait) > 800);
  assert.equal((await ops.imports.compare(t, w.project))!.source.id, id);
  await ops.ws.controlJob(t, job, "cancel");
  fixtures.set({ revoked: true });
  assert.equal((await sync("gsc")).error_code, "google_access_revoked");
  assert.equal((await property("gsc"))!.state, "reconnect_needed");
  fixtures.set({ missingAi: true });
  await connect("gsc");
  await ops.google.selectProperty(t, w.project, c, "sc-domain:example.org");
  await sync("gsc");
  assert.equal((await ops.imports.compare(t, w.project))!.rows[0]!.aiCurrent, null, "missing AI rows stay unknown");
  fixtures.set({});
});

test("disconnecting during a sync stops it from publishing", async () => {
  const before = (await ops.imports.compare(t, w.project))!.source.id;
  const c = (await property("gsc"))!.id;
  fixtures.set({ delayMs: 150, guideClicks: 1 });
  const job = await ops.google.syncNow(t, w.project, c);
  await until(
    "the job to start",
    async () => (await db.admin("select 1 from app.jobs where id = $1 and status = 'running'", [job])).rowCount,
  );
  await ops.google.disconnect(t, w.project, c);
  await until("the worker to notice", async () => worker.log().includes(job) && worker.log().includes("lease lost"));
  fixtures.set({});
  assert.equal((await db.admin("select status from app.jobs where id = $1", [job])).rows[0].status, "cancelled");
  assert.equal((await ops.imports.compare(t, w.project))!.source.id, before);
  assert.equal((await db.admin("select 1 from app.connection_credentials where connection_id = $1", [c])).rowCount, 0);
});

async function runSet(fixtureSet: string, modes = Object.keys(ops.vis.models)) {
  const v = await ops.vis.visibility(t, w.project);
  const { id } = await ops.vis.scheduleRun(t, w.project, {
    requestKey: key(),
    locale: "en-IN",
    fixtureSet,
    prompts: v.prompts.map((p) => p.id),
    brands: v.brands.map((b) => b.id),
    modes,
  });
  await until("the run", async () => {
    const r = await ops.vis.getRun(t, w.project, id);
    return r.run.done === r.run.scheduled;
  });
  return ops.vis.getRun(t, w.project, id);
}
const ownMetric = (r: Awaited<ReturnType<typeof runSet>>, provider: string) => {
  const { mode: _m, brand_id: _b, provider: _p, ...m } = r.metrics.find((x) => x.provider === provider && x.brand_id === r.brands[0]!.id)!;
  return m;
};

test("AI answers are counted once each, and a pooled trend is withheld after an outage", async () => {
  await ops.vis.addBrand(t, w.project, { name: "Example Run", aliases: "", notThis: "", domains: "https://www.example.org/", isOwn: true });
  await ops.vis.addBrand(t, w.project, { name: "Acme Run", aliases: "Acme", notThis: "", domains: "acme.test", isOwn: false });
  await ops.vis.addPrompt(t, w.project, { text: "What is a good first 5K plan?", kind: "neutral" });
  const base = await runSet("baseline");
  assert.deepEqual(ownMetric(base, "openai"), {
    scheduled: 1,
    eligible: 1,
    excluded: 0,
    failed: 0,
    uncertain: 0,
    pending: 0,
    mentions: 1,
    recommendations: 1,
    recommendation_known: 1,
    citations: 1,
  });
  assert.equal(ownMetric(base, "anthropic").citations, 0, "a retrieved page is not a citation");
  assert.equal(ownMetric(base, "google").mentions, 0, "model thoughts are not part of the answer");
  assert.equal(ownMetric(base, "perplexity").citations, 1);
  const outage = await runSet("outage");
  assert.deepEqual([ownMetric(outage, "perplexity").eligible, ownMetric(outage, "perplexity").failed], [0, 1]);
  const compared = ops.vis.compareRuns(base, outage);
  assert.equal(compared.trends.find((x) => x.provider === "openai")!.withheld, null);
  assert.ok(compared.trends.find((x) => x.provider === "perplexity")!.withheld);
  assert.ok(compared.pooled.every((p) => p.withheld));
  assert.ok(ops.vis.compareRuns(base, await runSet("baseline")).pooled.every((p) => !p.withheld));
});

test("failed searches, unreadable replies and unclear charges are never counted as answers", async () => {
  const failed = await runSet("search-failed", ["anthropic/messages_web_search"]);
  assert.deepEqual([failed.observations[0]!.search_status, failed.observations[0]!.eligible], ["failed", false]);
  const malformed = await runSet("malformed", ["openai/responses_web_search"]);
  assert.match(malformed.observations[0]!.exclusion!, /could not be read/);
  const sent = fixtures.calls.filter((c) => c.path.startsWith("/perplexity")).length;
  const unclear = await runSet("unclear", ["perplexity/agent_api"]);
  assert.equal(unclear.observations[0]!.status, "uncertain");
  assert.equal(fixtures.calls.filter((c) => c.path.startsWith("/perplexity")).length, sent + 1, "the request is not repeated");
  const reservation = await db.admin("select state from app.usage_reservations where key = $1", [unclear.observations[0]!.id]);
  assert.equal(reservation.rows[0].state, "uncertain");
});

test("live, disabled and unknown provider modes are refused by the database", async () => {
  const v = await ops.vis.visibility(t, w.project);
  const schedule = (transport: string, provider: string, mode: string) =>
    db.as(w.owner, w.org, (c) =>
      c.query("select app.schedule_run($1, $2, $3, 'en-IN', $4, $5, $6)", [
        w.project,
        transport,
        transport === "fixture" ? "baseline" : null,
        v.prompts.map((p) => p.id),
        v.brands.map((b) => b.id),
        JSON.stringify([{ provider, mode, model: "m" }]),
      ]),
    );
  await assert.rejects(schedule("live", "openai", "responses_web_search"), { code: "SAK14" });
  await assert.rejects(schedule("fixture", "google", "gemini_grounded"), { code: "SAK14" });
  await assert.rejects(schedule("fixture", "openai", "unknown"), { code: "SAK14" });
});

test("recommendations use recorded facts, and checked model wording is optional", async () => {
  const source = (await ops.imports.compare(t, w.project))!.source;
  assert.ok((await ops.recs.refreshRecommendations(t, w.project, source.id)) > 0);
  assert.equal(await ops.recs.refreshRecommendations(t, w.project, source.id), 0);
  const top = (await ops.recs.listRecommendations(t, w.project)).items[0]!;
  assert.deepEqual([top.page, top.rule, top.facts.missingAnswers], [guide, "answer_gap", 1]);
  await ops.recs.requestWording(t, w.project, top.id);
  const worded = await until("the wording", async () =>
    (await ops.recs.listRecommendations(t, w.project)).items.find((r) => r.id === top.id && r.explanation_source === "model"),
  );
  assert.match(worded.explanation!, /\{\{previousClicks\}\}/);
  await assert.rejects(
    ops.recs.decideRecommendation(stranger, other.project, { id: top.id, decision: "accepted", reason: "x" }),
    kind("not_found"),
  );
  await ops.recs.decideRecommendation(t, w.project, { id: top.id, decision: "dismissed", reason: "Seasonal." });
});

test("a saved report stays the same after new data arrives", async () => {
  const source = (await ops.imports.compare(t, w.project))!.source;
  const id = await ops.reports.createReport(t, w.project, { title: "Weekly", importId: source.id });
  const saved = await ops.reports.getReport(t, w.project, id);
  assert.equal(saved.body.recommendations[0]!.decision, "dismissed");
  await upload(periods, pages.replace("guide,70,1000", "guide,71,1000"));
  assert.deepEqual((await ops.reports.getReport(t, w.project, id)).body, saved.body);
  await assert.rejects(ops.reports.getReport(stranger, w.project, id), kind("not_found"));
  assert.equal(ops.reports.csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  const exported = JSON.stringify(await ops.reports.exportProject(t, w.project));
  for (const secret of ["sealed", w.owner.id, "fixture-refresh"]) assert.ok(!exported.includes(secret), secret);
});

test("an outcome compares two windows of the follow-up import, and needs both", async () => {
  const later = JSON.stringify({
    ...JSON.parse(periods),
    previous: ["2026-11-23", "2026-11-29"],
    current: ["2026-12-07", "2026-12-13"],
    exported: "2026-12-17",
  });
  const saved = await db.admin(
    "select p.id, r.import_id from app.publications p join app.reviews r on r.id = p.review_id where p.project_id = $1 and r.page = $2",
    [w.project, guide],
  );
  const outcome = (followUpImportId: string) =>
    ops.reviews.recordOutcome(t, w.project, {
      requestKey: key(),
      publicationId: saved.rows[0].id,
      followUpImportId,
      result: "declined",
      limitations: "One week only.",
    });
  const partial = await upload(later, pages.replace(/^previous,overall,https:\/\/example\.org\/guide,.*\n/m, ""));
  assert.equal(partial.end?.status, "succeeded");
  await assert.rejects(outcome(partial.id), kind("invalid"), "a missing window cannot show a direction");
  const full = await upload(later, pages.replace("guide,100,1000", "guide,20,200").replace("guide,70,1000", "guide,15,200"));
  await outcome(full.id);
  const { outcomes } = await ops.reviews.getPageReview(t, w.project, saved.rows[0].import_id, guide);
  assert.deepEqual([outcomes[0]!.measured?.previous?.clicks, outcomes[0]!.measured?.current?.clicks], [20, 15]);
});

test("answers that may not be exported stay out, and old answer text is removed everywhere", async () => {
  const project = async () => (await ops.reports.exportProject(t, w.project)) as unknown as Exported;
  type Exported = { withheld: { observations: string[] }; tables: Record<string, Record<string, unknown>[]> };
  const text = (e: Exported) => ({
    answers: e.tables.observations!.filter((o) => o.answer).length,
    passages: e.tables.observation_brands!.filter((b) => b.passage).length,
    sources: e.tables.observation_sources!.length,
  });
  const open = await project();
  assert.ok(Object.values(text(open)).every((n) => n > 0));
  assert.deepEqual(open.withheld.observations, []);
  await db.admin("update app.runs set transport = 'live', fixture_set = null where project_id = $1", [w.project]);
  const closed = await project();
  assert.deepEqual(text(closed), { answers: 0, passages: 0, sources: 0 });
  assert.equal(closed.withheld.observations.length, closed.tables.observations!.length);
  await db.admin("update app.observations set observed_at = now() - interval '181 days' where project_id = $1", [w.project]);
  await db.pool("worker").query("select app.apply_retention()");
  const left = await db.admin("select 1 from app.observation_brands where project_id = $1 and passage is not null", [w.project]);
  assert.equal(left.rowCount, 0);
});

test("deleting a project removes its data and its files", async () => {
  await assert.rejects(ops.ws.deleteProject(t, w.project, "wrong"), kind("invalid"));
  await ops.ws.deleteProject(t, w.project, "Main");
  await until(
    "the purge",
    async () => (await db.admin("select 1 from app.deletion_tombstones where project_id = $1", [w.project])).rowCount,
  );
  const left = await db.admin(`select c.relname from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'project_id'
    where c.relnamespace = 'app'::regnamespace and c.relkind = 'r' and c.relname not in ('audit_log', 'deletion_tombstones', 'usage_reservations')`);
  for (const { relname } of left.rows)
    assert.equal((await db.admin(`select 1 from app.${relname} where project_id = $1`, [w.project])).rowCount, 0, relname);
});
