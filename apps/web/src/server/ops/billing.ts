import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { pool } from "../db";
import { env } from "../env";
import { AppError, toAppError } from "../errors";

const event = z.strictObject({
  id: z.string().min(1).max(200),
  organizationId: z.uuid(),
  type: z.literal("subscription.changed"),
  plan: z.enum(["trial", "team"]),
  status: z.enum(["active", "past_due", "cancelled"]),
  occurredAt: z.iso.datetime({ offset: true }),
  /** The plan ends by itself shortly after this, so a lost cancellation cannot keep it open. */
  paidThrough: z.iso.datetime({ offset: true }),
});

/**
 * A test adapter. It has no vendor and takes no money. It proves the order, repeat and signature rules
 * that a real adapter must keep. It is closed unless a signing secret is configured.
 */
export async function receiveBillingEvent(body: Buffer, signature: string | null): Promise<string> {
  const secret = env().BILLING_WEBHOOK_SECRET;
  if (!secret || env().APP_ENV === "production") throw new AppError("not_found", "Billing is not enabled.");
  const expected = createHmac("sha256", secret).update(body).digest();
  const given = Buffer.from(signature ?? "", "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new AppError("forbidden", "The signature is not valid.");
  const e = event.parse(JSON.parse(body.toString("utf8")));
  try {
    const { rows } = await pool("app").query("select app.apply_billing_event($1, $2, $3, $4, $5, $6, $7, $8) result", [
      e.id,
      e.organizationId,
      e.type,
      e.plan,
      e.status,
      e.occurredAt,
      e.paidThrough,
      body,
    ]);
    return rows[0].result as string;
  } catch (error) {
    throw toAppError(error) ?? error;
  }
}
