import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { bootstrap, localDir, port } from "./config";
import { start, stop } from "./postgres";

const command = process.argv[2];
if (command === "up") {
  await start();
  mkdirSync(join(localDir, "mail"), { recursive: true, mode: 0o700 });
  await bootstrap("sak_dev");
  console.log(`PostgreSQL 18 is ready on 127.0.0.1:${port}. Data and secrets are in .local/. Next: pnpm db:migrate`);
} else if (command === "down") {
  await stop();
  console.log("PostgreSQL stopped. Data in .local/pg18 is kept.");
} else {
  throw new Error("Use: tsx scripts/local.ts up|down");
}
