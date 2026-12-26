import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { bootstrapWith, databaseUrl, port, secrets, withClient } from "../../scripts/config";
import { migrate } from "../../scripts/migrate";
import { startFixtures } from "../fixtures/server";
import { person, testDatabase } from "./database";
import { startWorker } from "./worker";

test("a managed administrator without superuser can prepare a new database", async () => {
  const [admin, password, name] = [
    `rds_${randomBytes(4).toString("hex")}`,
    randomBytes(16).toString("hex"),
    `sak_test_${randomBytes(4).toString("hex")}`,
  ];
  const root = databaseUrl("postgres", "postgres");
  const url = (d: string) => `postgres://${admin}:${password}@127.0.0.1:${port}/${d}`;
  await withClient(root, async (c) => {
    await c.query("select pg_advisory_lock(hashtext('sak_bootstrap'))");
    await c.query(`create role ${admin} login createrole createdb password '${password}'`);
    // On a new server this administrator creates the roles itself, which gives it the same right.
    await c.query(`grant auth_owner, app_owner, web_auth, web_app, worker to ${admin} with admin option`);
  });
  try {
    for (let i = 0; i < 2; i++) await bootstrapWith(url, name, secrets().roles);
    assert.equal(await migrate("auth", databaseUrl("auth_owner", name)), 1);
    assert.ok((await migrate("app", databaseUrl("app_owner", name))) >= 7);
  } finally {
    await withClient(root, async (c) => {
      await c.query(`drop database if exists ${name} with (force)`);
      await c.query(`drop owned by ${admin}`);
      await c.query(`drop role ${admin}`);
    });
  }
});

test("an applied migration cannot be edited", async () => {
  const db = await testDatabase();
  try {
    await db.admin("update app.schema_migrations set sha256 = 'x' where name like '0001%'");
    await assert.rejects(migrate("app", databaseUrl("app_owner", db.name)), /changed after it was applied/);
  } finally {
    await db.close();
  }
});

test("the worker refuses unsafe settings and stops cleanly", async () => {
  const [db, fixtures] = await Promise.all([testDatabase(), startFixtures()]);
  try {
    const unsafe: Record<string, string>[] = [
      { FIXTURE_URL: "http://example.com" },
      { APP_ENV: "production" },
      { INTEGRATION_MODE: "live" },
      { TOKEN_KEY: "short" },
    ];
    for (const extra of unsafe) {
      assert.equal(await startWorker(db, fixtures.url, extra).exited, 1, JSON.stringify(extra));
    }
    const separate = new URL(databaseUrl("worker", db.name));
    const [secret] = [separate.password];
    separate.password = "";
    const worker = startWorker(db, fixtures.url, { WORKER_DATABASE_URL: separate.href, WORKER_DATABASE_PASSWORD: secret });
    while (!worker.log().includes("worker ready")) await new Promise((done) => setTimeout(done, 50));
    assert.ok(!worker.log().includes(secret));
    assert.equal(await worker.stop(), 0);
  } finally {
    await fixtures.close();
    await db.close();
  }
});

test("a killed worker's job is finished by the next worker", async () => {
  const [db, fixtures] = await Promise.all([testDatabase(), startFixtures()]);
  try {
    const w = await db.workspace(person("ann"), "Crash");
    const { rows } = await db.admin(
      "insert into app.snapshots (organization_id, project_id, site_id, page, version, captured_on, media_type, rendering, body, body_sha256, created_by) values ($1, $2, $3, 'https://example.org/', 1, '2026-12-01', 'text/plain', 'complete', 'Hello', 'x', 'x') returning id",
      [w.org, w.project, w.site],
    );
    await db.admin(
      "insert into app.jobs (organization_id, project_id, kind, dedupe_key, payload, created_by, status, attempts, lease_generation, lease_expires_at, worker_id) values ($1, $2, 'inspect_snapshot', 'x', jsonb_build_object('snapshotId', $3::text), 'x', 'running', 1, 1, now() - interval '1 second', 'killed')",
      [w.org, w.project, rows[0].id],
    );
    const worker = startWorker(db, fixtures.url);
    for (let i = 0; i < 100 && !worker.log().includes("job finished"); i++) await new Promise((done) => setTimeout(done, 50));
    await worker.kill("SIGKILL");
    const job = await db.admin("select status, attempts, lease_generation from app.jobs");
    assert.deepEqual(job.rows, [{ status: "succeeded", attempts: 2, lease_generation: "2" }]);
  } finally {
    await fixtures.close();
    await db.close();
  }
});
