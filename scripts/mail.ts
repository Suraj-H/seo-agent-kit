import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { localDir } from "./config";

const directory = join(localDir, "mail");
const files = existsSync(directory) ? readdirSync(directory).sort().slice(-5) : [];
if (!files.length) console.log("No local mail yet.");
for (const file of files) {
  const mail = JSON.parse(readFileSync(join(directory, file), "utf8"));
  console.log(`${mail.sentAt}  ${mail.to}  ${mail.subject}\n${mail.text}\n`);
}
