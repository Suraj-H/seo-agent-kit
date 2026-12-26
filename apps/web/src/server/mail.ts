import "server-only";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AuthMail } from "./auth-options";
import { env } from "./env";

/** Local work writes mail to a private folder. No live mail provider is chosen yet, so other environments fail visibly. */
export async function sendMail(mail: AuthMail): Promise<void> {
  const directory = env().MAIL_SINK_DIR;
  if (!directory) throw new Error("No mail provider is configured");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const sentAt = new Date().toISOString();
  await writeFile(join(directory, `${sentAt.replaceAll(":", "-")}-${randomUUID()}.json`), JSON.stringify({ sentAt, ...mail }, null, 2), {
    mode: 0o600,
  });
}
