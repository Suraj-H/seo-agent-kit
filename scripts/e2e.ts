// Runs the browser tests against the production web build, the real worker and a new database.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { startFixtures } from "../tests/fixtures/server";
import { bootstrap, databaseUrl, localDir, processEnv, root, withClient } from "./config";
import { migrate } from "./migrate";

const database = "sak_e2e";
const url = "http://localhost:3100";
const mail = join(localDir, "e2e-mail");
const web = join(root, "apps/web/.next/standalone/apps/web/server.js");
if (!existsSync(web)) throw new Error("Run pnpm build first.");

const drop = () => withClient(databaseUrl("postgres", "postgres"), (c) => c.query(`drop database if exists ${database} with (force)`));
await drop();
await bootstrap(database);
await migrate("auth", databaseUrl("auth_owner", database));
await migrate("app", databaseUrl("app_owner", database));
rmSync(mail, { recursive: true, force: true });
mkdirSync(mail, { recursive: true, mode: 0o700 });

const fixtures = await startFixtures();
const children: ChildProcess[] = [];
const run = (command: string, args: string[], env: Record<string, string>) => {
  const child = spawn(command, args, {
    cwd: root,
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env, FIXTURE_URL: fixtures.url },
    stdio: ["ignore", "ignore", "inherit"],
  });
  children.push(child);
  return child;
};
let code = 1;
try {
  run(join(root, "target/debug/processor"), [], processEnv("worker", database));
  run(process.execPath, [web], {
    ...processEnv("web", database),
    BETTER_AUTH_URL: url,
    MAIL_SINK_DIR: mail,
    PORT: "3100",
    HOSTNAME: "127.0.0.1",
    NODE_ENV: "production",
  });
  for (let i = 0; ; i++) {
    if (
      await fetch(`${url}/api/health`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    if (i > 100) throw new Error("The web app did not start");
    await new Promise((done) => setTimeout(done, 100));
  }
  const tests = spawn("pnpm", ["exec", "playwright", "test", ...process.argv.slice(2)], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, E2E_URL: url, E2E_MAIL: mail, E2E_FIXTURES: fixtures.url, E2E_DATABASE_URL: databaseUrl("postgres", database) },
  });
  code = await new Promise((done) => tests.on("exit", (c) => done(c ?? 1)));
} finally {
  await Promise.all(
    children.map(
      (c) =>
        new Promise((done) => {
          if (c.exitCode !== null) return done(null);
          c.on("exit", done);
          c.kill("SIGTERM");
        }),
    ),
  );
  await fixtures.close();
  await drop();
  rmSync(mail, { recursive: true, force: true });
}
process.exit(code);
