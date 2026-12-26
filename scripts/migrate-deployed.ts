// The one-off migration task in AWS. It prepares roles and then applies migrations as each schema owner.
import { bootstrapWith } from "./config";
import { migrate } from "./migrate";

const need = (name: string) =>
  process.env[name] ||
  (() => {
    throw new Error(`${name} is not set`);
  })();
const [host, database] = [need("DB_HOST"), need("DB_NAME")];
const passwords: Record<string, string> = Object.fromEntries(
  ["auth_owner", "app_owner", "web_auth", "web_app", "worker"].map((role) => [role, need(`PASSWORD_${role.toUpperCase()}`)]),
);
const address = (user: string, password: string, name: string) =>
  `postgres://${user}:${encodeURIComponent(password)}@${host}:5432/${name}?sslmode=verify-full&sslrootcert=/etc/ssl/rds.pem`;

await bootstrapWith((name) => address(need("DB_ADMIN_USER"), need("DB_ADMIN_PASSWORD"), name), database, passwords);
for (const schema of ["auth", "app"] as const) {
  console.log(`${schema}: ${await migrate(schema, address(`${schema}_owner`, passwords[`${schema}_owner`] ?? "", database))} applied`);
}
