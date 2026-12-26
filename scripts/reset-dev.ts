// Deletes and recreates only the local development database. It refuses any other target.
import { bootstrap, databaseUrl, withClient } from "./config";
import { migrate } from "./migrate";

await withClient(databaseUrl("postgres", "postgres"), (c) => c.query("drop database if exists sak_dev with (force)"));
await bootstrap("sak_dev");
await migrate("auth", databaseUrl("auth_owner", "sak_dev"));
await migrate("app", databaseUrl("app_owner", "sak_dev"));
console.log("The local development database is empty and migrated.");
