import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { receiveBillingEvent } from "../../apps/web/src/server/ops/billing";

// No database is needed: every case here must be refused before one is opened.
const env = {
  APP_ENV: "local",
  INTEGRATION_MODE: "fixture",
  BETTER_AUTH_URL: "http://localhost:3000",
  BETTER_AUTH_SECRET: "x".repeat(44),
  TOKEN_KEY: Buffer.alloc(32, 1).toString("base64"),
  AUTH_DATABASE_URL: "postgres://web_auth@127.0.0.1:1/none",
  APP_DATABASE_URL: "postgres://web_app@127.0.0.1:1/none",
  MAIL_SINK_DIR: "/tmp/none",
  FIXTURE_URL: "http://127.0.0.1:1",
  BILLING_WEBHOOK_SECRET: "unit-test-signing-secret-of-enough-length",
};

test("a billing event needs a valid signature over the exact bytes", async () => {
  Object.assign(process.env, env);
  const body = Buffer.from('{"id":"e1"}');
  const sign = (secret: string, b = body) => createHmac("sha256", secret).update(b).digest("hex");
  for (const signature of [null, "", "00", sign("another"), sign(env.BILLING_WEBHOOK_SECRET, Buffer.from('{"id":"e2"}'))])
    await assert.rejects(receiveBillingEvent(body, signature), { kind: "forbidden" });
  // The right signature gets past the check, and then the incomplete event itself is refused.
  await assert.rejects(receiveBillingEvent(body, sign(env.BILLING_WEBHOOK_SECRET)), { name: "ZodError" });
});
