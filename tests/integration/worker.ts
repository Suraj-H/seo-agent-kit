import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { processEnv, root } from "../../scripts/config";
import type { TestDatabase } from "./database";

export function startWorker(db: TestDatabase, fixtureUrl: string, extra: Record<string, string> = {}) {
  const child: ChildProcess = spawn(join(root, "target/debug/processor"), {
    env: { ...processEnv("worker", db.name), FIXTURE_URL: fixtureUrl, ...extra },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout?.on("data", (d) => {
    log += d;
  });
  child.stderr?.on("data", (d) => {
    log += d;
  });
  const exited = new Promise<number | null>((done) => child.on("exit", done));
  return {
    log: () => log,
    exited,
    kill: async (signal: NodeJS.Signals) => {
      child.kill(signal);
      return exited;
    },
    stop: async () => {
      child.kill("SIGTERM");
      return exited;
    },
  };
}

export async function until<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for: ${what}`);
}

export async function jobEnds(db: TestDatabase, id: string) {
  return until(`job ${id}`, async () => {
    const { rows } = await db.admin(
      "select status, error_code, error_message, attempts from app.jobs where id = $1 and finished_at is not null",
      [id],
    );
    return rows[0] as { status: string; error_code: string | null; error_message: string | null; attempts: number } | undefined;
  });
}
