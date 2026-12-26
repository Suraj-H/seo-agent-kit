import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Db, Tenant } from "./db";
import { AppError } from "./errors";

/**
 * Makes a form submission safe to repeat. The same key with the same input returns the first result.
 * The same key with different input is refused. The key is stored in the same transaction as the change.
 */
export async function once<T>(db: Db, t: Tenant, key: string, operation: string, input: unknown, run: () => Promise<T>): Promise<T> {
  z.uuid("Reload the page and try again.").parse(key);
  const sha = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const added = await db.query(
    "insert into app.request_keys (organization_id, user_id, key, operation, input_sha256) values ($1, $2, $3, $4, $5) on conflict do nothing",
    [t.org, t.user.id, key, operation, sha],
  );
  if (!added.rowCount) {
    const { rows } = await db.query("select operation, input_sha256, result from app.request_keys where key = $1", [key]);
    if (rows[0]?.operation !== operation || rows[0]?.input_sha256 !== sha)
      throw new AppError("conflict", "This form was already sent with different values. Reload the page and try again.");
    return rows[0].result as T;
  }
  const result = await run();
  await db.query("update app.request_keys set result = $2 where key = $1", [key, JSON.stringify(result ?? null)]);
  return result;
}
