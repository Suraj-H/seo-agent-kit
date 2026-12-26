import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import { code, person, type TestDatabase, testDatabase, type Workspace } from "./database";

// These tests act as the worker role directly, so they can stop at any point a real worker could crash.
let db: TestDatabase;
let w: Workspace;
const owner = person("owner");
type Claimed = { id: string; lease_generation: string; attempts: number };

before(async () => {
  db = await testDatabase();
  w = await db.workspace(owner, "Jobs");
});
after(() => db.close());

const add = async (key: string, attempts = 5) =>
  (
    await db.as(owner, w.org, (c) =>
      c.query(
        "insert into app.jobs (organization_id, project_id, kind, dedupe_key, max_attempts, created_by) values ($1, $2, 'import', $3, $4, 'x') returning id",
        [w.org, w.project, key, attempts],
      ),
    )
  ).rows[0].id as string;
const claim = async (name = "w", seconds = 60) =>
  (await db.pool("worker").query("select * from app.claim_job($1, $2) where id is not null", [name, seconds])).rows[0] as
    | Claimed
    | undefined;
async function under<T>(job: Claimed, run: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db.pool("worker").connect();
  try {
    await c.query("begin");
    await c.query("select set_config('app.job_id', $1, true), set_config('app.job_generation', $2, true)", [job.id, job.lease_generation]);
    const result = await run(c);
    await c.query("commit");
    return result;
  } catch (error) {
    await c.query("rollback");
    throw error;
  } finally {
    c.release();
  }
}
const finish = (job: Claimed, outcome = "succeeded") =>
  under(job, (c) => c.query("select app.finish_job($1, 'code', 'why', 60)", [outcome]));
const status = async (id: string) => (await db.admin("select status, error_code from app.jobs where id = $1", [id])).rows[0];
const expire = (id: string) => db.admin("update app.jobs set lease_expires_at = now() - interval '1 second' where id = $1", [id]);

test("parallel workers never receive the same job", async () => {
  await Promise.all(["a", "b", "c"].map((k) => add(k)));
  const claimed = await Promise.all(Array.from({ length: 8 }, (_, i) => claim(`w${i}`)));
  const ids = claimed.filter(Boolean).map((j) => (j as Claimed).id);
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 3);
  for (const j of claimed) if (j) await finish(j);
});

test("the same work cannot be queued twice while it is active", async () => {
  await add("once");
  await assert.rejects(add("once"), code("23505"));
  await finish((await claim()) as Claimed);
  await add("once");
  await finish((await claim()) as Claimed);
});

test("after a crash another worker takes over and the first one can no longer write", async () => {
  const id = await add("crash");
  const first = (await claim("first")) as Claimed;
  await expire(id);
  const second = (await claim("second")) as Claimed;
  assert.equal(second.id, id);
  assert.equal(second.attempts, 2);
  assert.equal((await under(first, (c) => c.query("select id from app.sites"))).rowCount, 0);
  await assert.rejects(finish(first), code("SAK04"));
  assert.equal((await under(second, (c) => c.query("select id from app.sites"))).rowCount, 1);
  await finish(second);
  assert.equal((await status(id)).status, "succeeded");
});

test("a job that keeps crashing ends as a visible failure", async () => {
  const id = await add("fragile", 1);
  await claim();
  await expire(id);
  assert.equal(await claim(), undefined);
  assert.deepEqual(await status(id), { status: "failed", error_code: "attempts_exhausted" });
});

test("a retry waits and the last attempt fails", async () => {
  const id = await add("retry", 2);
  await finish((await claim()) as Claimed, "retry");
  assert.equal(await claim(), undefined, "not before its wait is over");
  await db.admin("update app.jobs set run_after = now() where id = $1", [id]);
  await finish((await claim()) as Claimed, "retry");
  assert.equal((await status(id)).status, "failed");
});

test("the worker sees only the project of its current job", async () => {
  const other = await db.workspace(person("other"), "Other");
  await add("scope");
  const job = (await claim()) as Claimed;
  const sites = await under(job, (c) => c.query("select id from app.sites"));
  assert.deepEqual(sites.rows, [{ id: w.site }]);
  assert.equal((await db.pool("worker").query("select id from app.sites")).rowCount, 0, "nothing without a job");
  await assert.rejects(
    under(job, (c) =>
      c.query(
        "insert into app.imports (organization_id, project_id, site_id, source, label, property, search_type, grain, filters, time_zone, previous_start, previous_end, current_start, current_end, coverage, exported_on, source_revision, input_sha256, revision, created_by) values ($1, $2, $3, 'gsc_api', 'SYNTHETIC', 'p', 'web', 'page', '', 'UTC', '2026-10-05', '2026-11-01', '2026-11-02', '2026-11-29', 'partial', '2026-12-01', 'r', repeat('0', 64), 1, 'worker')",
        [other.org, other.project, other.site],
      ),
    ),
    code("42501"),
  );
  await assert.rejects(
    under(job, (c) => c.query("select app.purge_project()")),
    code("42501"),
  );
  await finish(job);
});

test("archived projects start no work, and deletion cancels the queue first", async () => {
  const kim = person("kim");
  const x = await db.workspace(kim, "Delete me");
  const queued = await db.as(kim, x.org, (c) =>
    c.query(
      "insert into app.jobs (organization_id, project_id, kind, dedupe_key, created_by) values ($1, $2, 'import', 'q', 'x') returning id",
      [x.org, x.project],
    ),
  );
  await db.as(kim, x.org, (c) => c.query("update app.projects set archived_at = now() where id = $1", [x.project]));
  assert.equal(await claim(), undefined);
  await db.as(kim, x.org, (c) => c.query("select app.request_project_deletion($1)", [x.project]));
  assert.equal((await status(queued.rows[0].id)).status, "cancelled");
  await under((await claim()) as Claimed, (c) => c.query("select app.purge_project()"));
  assert.equal((await db.admin("select 1 from app.projects where id = $1", [x.project])).rowCount, 0);
  assert.equal((await db.admin("select 1 from app.sites where project_id = $1", [x.project])).rowCount, 0);
  assert.equal((await db.admin("select 1 from app.deletion_tombstones where project_id = $1", [x.project])).rowCount, 1);
});

test("deleting a project stops work that is running and closes its reservation", async () => {
  const zoe = person("zoe");
  const x = await db.workspace(zoe, "Busy");
  await db.admin("insert into app.subscriptions values ($1, 'team', 'active', now(), now() + interval '1 month')", [x.org]);
  const { rows } = await db.as(zoe, x.org, (c) =>
    c.query("insert into app.prompts (organization_id, project_id, text, kind) values ($1, $2, 'Which plan?', 'neutral') returning id", [
      x.org,
      x.project,
    ]),
  );
  const brand = await db.as(zoe, x.org, (c) =>
    c.query("insert into app.brands (organization_id, project_id, name, is_own) values ($1, $2, 'Acme', true) returning id", [
      x.org,
      x.project,
    ]),
  );
  await db.as(zoe, x.org, (c) =>
    c.query("select app.schedule_run($1, 'fixture', 'baseline', 'en-IN', $2, $3, $4)", [
      x.project,
      [rows[0].id],
      [brand.rows[0].id],
      JSON.stringify([{ provider: "openai", mode: "responses_web_search", model: "m" }]),
    ]),
  );
  const running = (await claim()) as Claimed;
  const remove = () => db.as(zoe, x.org, (c) => c.query("select app.request_project_deletion($1)", [x.project]));
  await remove();
  await assert.rejects(finish(running), code("SAK04"));
  assert.deepEqual((await db.admin("select state from app.usage_reservations where organization_id = $1", [x.org])).rows, [
    { state: "released" },
  ]);
  await assert.rejects(remove(), code("P0002"), "one deletion at a time");
  await db.admin("update app.jobs set status = 'failed', finished_at = now() where project_id = $1 and kind = 'delete_project'", [
    x.project,
  ]);
  await remove();
  await under((await claim()) as Claimed, (c) => c.query("select app.purge_project()"));
  assert.equal((await db.admin("select 1 from app.projects where id = $1", [x.project])).rowCount, 0);
});

test("two people can start runs in one organisation at the same time", async () => {
  const x = await db.workspace(person("duo"), "Duo");
  // Each transaction first writes a row that points at the organisation, then takes the organisation's usage lock.
  const start = (id: string) =>
    db.as(x.owner, x.org, async (c) => {
      await c.query("insert into app.request_keys (organization_id, user_id, key, operation, input_sha256) values ($1, $2, $3, 'x', 'x')", [
        x.org,
        x.owner.id,
        crypto.randomUUID(),
      ]);
      await c.query("select pg_sleep(0.2)");
      await c.query("insert into app.projects (organization_id, name, created_by) values ($1, $2, 'x')", [x.org, id]);
    });
  await db.admin("insert into app.subscriptions values ($1, 'team', 'active', now(), now() + interval '1 month')", [x.org]);
  const both = await Promise.allSettled([start("one"), start("two")]);
  assert.deepEqual(
    both.map((r) => r.status),
    ["fulfilled", "fulfilled"],
  );
});

test("a paid provider mode without an end date is not approved", async () => {
  const x = await db.workspace(person("eve"), "No end");
  await db.admin(
    "update app.provider_modes set state = 'approved', may_collect = true, may_store = true, may_analyse = true, may_display = true, max_cost_micros = 1, expires_on = null where provider = 'openai'",
  );
  const as = (sql: string, v: unknown[]) => db.as(x.owner, x.org, (c) => c.query(sql, v));
  const p = await as(
    "insert into app.prompts (organization_id, project_id, text, kind) values ($1, $2, 'Which?', 'neutral') returning id",
    [x.org, x.project],
  );
  const b = await as("insert into app.brands (organization_id, project_id, name, is_own) values ($1, $2, 'A', true) returning id", [
    x.org,
    x.project,
  ]);
  await assert.rejects(
    as("select app.schedule_run($1, 'live', null, 'en-IN', $2, $3, $4)", [
      x.project,
      [p.rows[0].id],
      [b.rows[0].id],
      JSON.stringify([{ provider: "openai", mode: "responses_web_search", model: "m" }]),
    ]),
    code("SAK14"),
  );
  await db.admin("update app.provider_modes set state = 'pending' where provider = 'openai'");
});

test("restoring an archived project cannot pass the plan's project limit", async () => {
  const ray = person("ray");
  const x = await db.workspace(ray, "One");
  const run = (sql: string, values: unknown[]) => db.as(ray, x.org, (c) => c.query(sql, values));
  const create = () => run("insert into app.projects (organization_id, name, created_by) values ($1, 'More', 'x')", [x.org]);
  await run("update app.projects set archived_at = now() where id = $1", [x.project]);
  await create();
  await create();
  await assert.rejects(run("update app.projects set archived_at = null where id = $1", [x.project]), code("SAK06"));
});

test("a deleted project does not come back with an old backup", async () => {
  const lee = person("lee");
  const x = await db.workspace(lee, "Restored");
  const { rows } = await db.admin("select app.reapply_deletions(array[$1]::uuid[]) n", [x.project]);
  assert.equal(rows[0].n, 1);
  assert.equal((await db.admin("select 1 from app.projects where id = $1", [x.project])).rowCount, 0);
});

test("a connection is synced again after a week, once, and only while it is active", async () => {
  const x = await db.workspace(person("weekly"), "Weekly");
  const add = async (provider: string, state: string, age: string) =>
    (
      await db.admin(
        `insert into app.connections (organization_id, project_id, site_id, provider, scopes, google_subject, property, state, connected_by, last_synced_at)
         values ($1, $2, $3, $4, '{}', 's', 'p', $5, 'x', now() - $6::interval) returning id`,
        [x.org, x.project, x.site, provider, state, age],
      )
    ).rows[0].id;
  const due = await add("gsc", "active", "8 days");
  await add("ga4", "reconnect_needed", "30 days");
  const queue = async () => (await db.pool("worker").query("select app.queue_due_syncs() n")).rows[0].n;
  assert.deepEqual([await queue(), await queue()], [1, 0]);
  const job = (await claim()) as Claimed & { connection_id: string };
  assert.equal(job.connection_id, due);
  await finish(job);
  assert.equal(await queue(), 0, "not again on the same day");
});

test("choosing another property stops the running sync and makes the new one due", async () => {
  const kai = person("kai");
  const x = await db.workspace(kai, "Property");
  const { id } = (
    await db.admin(
      `insert into app.connections (organization_id, project_id, site_id, provider, scopes, google_subject, property, state, connected_by, last_synced_at, available_properties)
       values ($1, $2, $3, 'gsc', '{}', 's', 'a', 'active', 'x', now() - interval '8 days', '[{"id": "a"}, {"id": "b"}]') returning id`,
      [x.org, x.project, x.site],
    )
  ).rows[0];
  const queue = () => db.pool("worker").query("select app.queue_due_syncs() n");
  const select = (to: string) => db.as(kai, x.org, (c) => c.query("select app.select_property($1, $2)", [id, to]));
  await queue();
  const old = (await claim()) as Claimed;
  await select("a");
  assert.equal((await status(old.id)).status, "running", "the same choice changes nothing");
  await select("b");
  await assert.rejects(finish(old), code("SAK04"));
  assert.equal((await db.admin("select last_synced_at from app.connections where id = $1", [id])).rows[0].last_synced_at, null);
  await queue();
  await finish((await claim()) as Claimed);
  await db.admin("update app.connections set last_synced_at = now() where id = $1", [id]);
  await select("a");
  assert.equal((await queue()).rows[0].n, 1, "a finished sync of the earlier property does not delay the new one");
  const next = (await claim()) as Claimed;
  await db.admin("update app.jobs set status = 'cancelled', finished_at = now() where id = $1", [next.id]);
  assert.equal((await queue()).rows[0].n, 0, "a sync that a person cancelled does not come back within the hour");
});

test("an import whose check was cancelled is closed, so the file can be sent again", async () => {
  const add = async (sha: string) =>
    (
      await db.admin(
        `with i as (insert into app.imports (organization_id, project_id, site_id, source, label, property, search_type, grain, filters, time_zone, previous_start, previous_end, current_start, current_end, coverage, exported_on, source_revision, input_sha256, revision, created_by)
           values ($1, $2, $3, 'gsc_csv', 'SYNTHETIC', 'p', 'web', 'page', '', 'UTC', '2026-10-05', '2026-11-01', '2026-11-02', '2026-11-29', 'partial', '2026-12-01', 'r', repeat($4, 64),
             1 + (select count(*) from app.imports where site_id = $3), 'x') returning id)
         insert into app.jobs (organization_id, project_id, kind, dedupe_key, payload, created_by, max_attempts)
         select $1, $2, 'import', id::text, jsonb_build_object('importId', id), 'x', 1 from i returning id, payload->>'importId' import`,
        [w.org, w.project, w.site, sha],
      )
    ).rows[0] as { id: string; import: string };
  const state = async (id: string) => (await db.admin("select state from app.imports where id = $1", [id])).rows[0].state;
  const cancelled = await add("a");
  await db.as(owner, w.org, (c) => c.query("select app.control_job($1, 'cancel')", [cancelled.id]));
  assert.equal(await state(cancelled.import), "failed");
  const crashed = await add("a");
  await claim();
  await expire(crashed.id);
  assert.equal(await claim(), undefined);
  assert.equal(await state(crashed.import), "failed");
});

// Provider modes are approved here only inside this throwaway database. No request leaves: the test plays the worker.
test("every paid request is counted once, on the day it is sent, and is free only when it was refused", async () => {
  const pat = person("pat");
  const x = await db.workspace(pat, "Paid");
  await db.admin("insert into app.subscriptions values ($1, 'team', 'active', now(), now() + interval '1 month')", [x.org]);
  await db.admin(
    "update app.provider_modes set state = 'approved', may_collect = true, may_store = true, may_analyse = true, may_display = true, max_cost_micros = 100, expires_on = current_date + 1 where provider = 'anthropic'",
  );
  const run = <T extends pg.QueryResultRow>(sql: string, values: unknown[]) => db.as(pat, x.org, (c) => c.query<T>(sql, values));
  const prompt = (
    await run<{ id: string }>(
      "insert into app.prompts (organization_id, project_id, text, kind) values ($1, $2, 'Which plan?', 'neutral') returning id",
      [x.org, x.project],
    )
  ).rows[0]!.id;
  const brand = (
    await run<{ id: string }>(
      "insert into app.brands (organization_id, project_id, name, is_own) values ($1, $2, 'Acme', true) returning id",
      [x.org, x.project],
    )
  ).rows[0]!.id;
  const observe = async () => {
    const targets = JSON.stringify([{ provider: "anthropic", mode: "messages_web_search", model: "m" }]);
    await run("select app.schedule_run($1, 'live', null, 'en-IN', $2, $3, $4)", [x.project, [prompt], [brand], targets]);
    const job = (await claim()) as Claimed & { payload: { observationId: string } };
    return { job, key: job.payload.observationId };
  };
  const send = (job: Claimed, key: string, cap = 1000) => under(job, (c) => c.query("select app.mark_dispatched($1, $2)", [key, cap]));
  const charge = async (key: string) =>
    (await db.admin("select state, actual from app.usage_reservations where meter = 'provider_cost_micros' and key = $1", [key])).rows[0];
  const end = (job: Claimed, outcome: string, error: string) =>
    under(job, (c) => c.query("select app.finish_job($1, $2, 'why', 60)", [outcome, error]));

  // The provider answered, saving failed, and the person cancels before the retry.
  const lost = await observe();
  await send(lost.job, lost.key);
  await end(lost.job, "retry", "database");
  await run("select app.control_job($1, 'cancel')", [lost.job.id]);
  assert.equal((await charge(lost.key)).state, "uncertain");

  const refused = await observe();
  await send(refused.job, refused.key);
  await end(refused.job, "failed", "provider_rejected");
  assert.deepEqual(await charge(refused.key), { state: "released", actual: "0" });

  // 100 is spent today. A request reserved on an earlier day still counts today when it is sent.
  const late = await observe();
  await db.admin(
    "update app.usage_reservations set created_at = now() - interval '40 days', period = period - interval '1 month' where key = $1",
    [late.key],
  );
  await assert.rejects(send(late.job, late.key, 199), code("SAK06"));
  await send(late.job, late.key, 200);
  const { rows } = await run<{ used: string }>("select used from app.my_usage() where meter = 'provider_cost_micros'", []);
  assert.equal(rows[0]!.used, "200", "it moved to the month it was sent in");
  await end(late.job, "needs_reconciliation", "uncertain_charge");

  const importId = (
    await db.admin(
      `insert into app.imports (organization_id, project_id, site_id, source, label, property, search_type, grain, filters, time_zone, previous_start, previous_end, current_start, current_end, coverage, exported_on, source_revision, input_sha256, revision, created_by)
       values ($1, $2, $3, 'gsc_csv', 'SYNTHETIC', 'p', 'web', 'page', '', 'UTC', '2026-10-05', '2026-11-01', '2026-11-02', '2026-11-29', 'partial', '2026-12-01', 'r', repeat('0', 64), 1, 'x') returning id`,
      [x.org, x.project, x.site],
    )
  ).rows[0].id;
  const recommendation = (
    await db.admin(
      "insert into app.recommendations (organization_id, project_id, site_id, import_id, page, rule, rule_version, facts, sources_missing) values ($1, $2, $3, $4, 'p', 'r', '1', '{}', '{}') returning id",
      [x.org, x.project, x.site, importId],
    )
  ).rows[0].id;
  const word = async () => {
    await run("select app.request_explanation($1, 'live')", [recommendation]);
    return (await claim()) as Claimed;
  };
  const spend = (job: Claimed, cap: number) => under(job, (c) => c.query("select app.dispatch_spend($1, $2)", [job.id, cap]));
  const first = await word();
  await assert.rejects(spend(first, 0), code("SAK06"), "a zero limit stops model wording too");
  await end(first, "failed", "cost_limit");
  assert.equal((await charge(first.id)).state, "released");
  for (const total of [300, 400]) {
    const job = await word();
    await spend(job, total);
    await under(job, async (c) => {
      await c.query("select app.settle_usage('provider_cost_micros', $1, 'settled', null)", [job.id]);
      await c.query("select app.finish_job('succeeded')");
    });
    assert.deepEqual(await charge(job.id), { state: "settled", actual: "100" }, "a repeated request is a new charge");
  }
});

test("only one of two parallel requests gets the last unit of a limit", async () => {
  const max = person("max");
  const x = await db.workspace(max, "Usage");
  const reserve = (key: string, n: number) =>
    db.admin("select app.reserve_usage($1, $2, 'observations', $3, $4)", [x.org, x.project, key, n]);
  await reserve("bulk", 99);
  const race = await Promise.allSettled([reserve("k1", 1), reserve("k2", 1)]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  await reserve("bulk", 99); // The same key again changes nothing.
  const usage = await db.as(max, x.org, (c) => c.query("select * from app.my_usage() where meter = 'observations'"));
  assert.deepEqual(usage.rows[0], { meter: "observations", used: "100", allowed: "100" });
});

test("billing events apply once, never move backwards, and a lost one cannot keep a plan open", async () => {
  const x = await db.workspace(person("bill"), "Billing");
  const later = new Date(Date.now() + 30 * 86_400_000).toISOString();
  const event = (id: string, plan: string, state: string, at: string, body = id, paid = later) =>
    db
      .pool("web_app")
      .query("select app.apply_billing_event($1, $2, 'change', $3, $4, $5, $6, $7) r", [
        id,
        x.org,
        plan,
        state,
        at,
        paid,
        Buffer.from(body),
      ])
      .then((r) => r.rows[0].r);
  const plan = async () => (await db.admin("select (app.entitlements($1)).code", [x.org])).rows[0].code;
  assert.equal(await event("e2", "team", "active", "2026-12-02T00:00:00Z"), "applied");
  assert.equal(await event("e2", "team", "active", "2026-12-02T00:00:00Z"), "duplicate");
  await assert.rejects(event("e2", "trial", "active", "2026-12-02T00:00:00Z", "changed"), code("SAK05"));
  assert.equal(await event("e1", "trial", "cancelled", "2026-12-01T00:00:00Z"), "stale");
  assert.equal(await plan(), "team");
  assert.equal(await event("e3", "team", "cancelled", "2026-12-02T00:00:00Z"), "applied", "a cancellation wins in the same instant");
  assert.equal(await plan(), "trial");
  assert.equal(
    await event("e4", "team", "active", "2026-12-04T00:00:00Z", "e4", new Date(Date.now() - 4 * 86_400_000).toISOString()),
    "applied",
  );
  assert.equal(await plan(), "trial", "the paid time is over and no event extended it");
});
