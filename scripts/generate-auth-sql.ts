// Prints the SQL that the pinned Better Auth version still needs. Review it, then save it under db/auth/.
import pg from "pg";
import { getMigrations } from "../apps/web/node_modules/better-auth/dist/db/get-migration.mjs";
import { authOptions } from "../apps/web/src/server/auth-options";
import { databaseUrl } from "./config";

const pool = new pg.Pool({ connectionString: databaseUrl("auth_owner", "sak_dev"), options: "-c search_path=auth" });
const { compileMigrations } = await getMigrations({ ...authOptions(async () => {}), database: pool });
console.log(await compileMigrations());
await pool.end();
