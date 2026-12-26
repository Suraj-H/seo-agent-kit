// The one-off migration task in AWS. It prepares roles and then applies migrations as each schema owner.
import { bootstrapWith } from "./config";
import { address, database, host, need, ownerAddress, passwords } from "./deployed";
import { migrate } from "./migrate";

await bootstrapWith((name) => address(need("DB_ADMIN_USER"), need("DB_ADMIN_PASSWORD"), name), database, passwords);
for (const schema of ["auth", "app"] as const) {
  console.log(`${schema}: ${await migrate(schema, ownerAddress(`${schema}_owner`))} applied`);
}
// Names the server, so a check of a restored copy cannot be mistaken for one of the live database.
console.log(`Database ${database} on ${host} is up to date`);
