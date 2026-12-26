import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { localDir, port, secrets } from "./config";

type Binaries = { initdb: string; pg_ctl: string };

async function binaries(): Promise<Binaries> {
  const entry = createRequire(import.meta.url).resolve("embedded-postgres");
  const platform = `@embedded-postgres/${process.platform}-${process.arch}`;
  return import(pathToFileURL(createRequire(entry).resolve(platform)).href);
}

export const mainDataDir = join(localDir, "pg18");

export async function start(dataDir = mainDataDir, onPort = port): Promise<void> {
  const { initdb, pg_ctl } = await binaries();
  if (!existsSync(join(dataDir, "PG_VERSION"))) {
    mkdirSync(localDir, { recursive: true, mode: 0o700 });
    const passwordFile = join(localDir, "initdb-password");
    writeFileSync(passwordFile, secrets().roles.postgres, { mode: 0o600 });
    try {
      execFileSync(
        initdb,
        ["-D", dataDir, "-U", "postgres", "-A", "scram-sha-256", `--pwfile=${passwordFile}`, "-E", "UTF8", "--locale=C"],
        { stdio: "pipe" },
      );
    } finally {
      rmSync(passwordFile);
    }
  }
  if (isRunning(pg_ctl, dataDir)) return;
  // Loopback TCP only. The Unix socket directory is disabled.
  const options = `-p ${onPort} -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c shared_buffers=64MB -c max_wal_size=256MB`;
  const log = join(localDir, `pg-${onPort}.log`);
  try {
    execFileSync(pg_ctl, ["-D", dataDir, "-l", log, "-o", options, "-w", "start"], { stdio: "ignore" });
  } catch {
    throw new Error(`PostgreSQL did not start on port ${onPort}. Another copy may use the port. The reason is at the end of ${log}`);
  }
}

export async function stop(dataDir = mainDataDir): Promise<void> {
  const { pg_ctl } = await binaries();
  if (isRunning(pg_ctl, dataDir)) execFileSync(pg_ctl, ["-D", dataDir, "-m", "fast", "-w", "stop"], { stdio: "ignore" });
}

function isRunning(pgCtl: string, dataDir: string): boolean {
  try {
    execFileSync(pgCtl, ["-D", dataDir, "status"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
