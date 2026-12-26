// Starts the fixtures, the worker and the web app, and stops all of them together.
// With --google, real read-only Google data replaces the fixtures, in a separate database. See docs/operations.md.
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { startFixtures } from "../tests/fixtures/server";
import { bootstrap, databaseUrl, localDir, processEnv, root } from "./config";
import { startGoogle } from "./google-readonly";
import { migrate } from "./migrate";

const real = process.argv.includes("--google");
const database = real ? "sak_google" : "sak_dev";
if (real) {
  await bootstrap(database);
  await migrate("auth", databaseUrl("auth_owner", database));
  await migrate("app", databaseUrl("app_owner", database));
}
const fixtures = await (real ? startGoogle : startFixtures)(3199);
const children: ChildProcess[] = [];
const run = (command: string, args: string[], cwd: string, env: Record<string, string>) => {
  // Each process receives only its own settings, plus the basics a program needs to start.
  const base = Object.fromEntries(
    ["PATH", "HOME", "TMPDIR", "TERM", "LANG", "CARGO_HOME", "RUSTUP_HOME"].flatMap((k) =>
      process.env[k] ? [[k, process.env[k] as string]] : [],
    ),
  );
  const child = spawn(command, args, { cwd, env: { ...base, ...env, FIXTURE_URL: fixtures.url }, stdio: "inherit" });
  child.on("exit", (code) => stop(code ?? 0));
  children.push(child);
};
let stopping = false;
function stop(code: number) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  void fixtures.close().then(() => process.exit(code));
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
const mode = { FIXTURE_IS_REAL_GOOGLE: String(real) };
run("cargo", ["run", "--quiet", "--locked", "-p", "processor"], root, {
  ...processEnv("worker", database),
  ...mode,
});
run("pnpm", ["run", "dev"], join(root, "apps/web"), { ...processEnv("web", database), ...mode, NEXT_TELEMETRY_DISABLED: "1" });
console.log(`Web app: http://localhost:3000   Local mail: ${join(localDir, "mail")} (read it with pnpm mail)`);
