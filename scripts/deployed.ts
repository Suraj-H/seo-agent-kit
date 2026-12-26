// Settings of the one-off tasks in AWS.
export const need = (name: string) =>
  process.env[name] ||
  (() => {
    throw new Error(`${name} is not set`);
  })();
export const [host, database] = [need("DB_HOST"), need("DB_NAME")];
export const passwords: Record<string, string> = Object.fromEntries(
  ["auth_owner", "app_owner", "web_auth", "web_app", "worker"].map((role) => [role, need(`PASSWORD_${role.toUpperCase()}`)]),
);
export const address = (user: string, password: string, name: string) =>
  `postgres://${user}:${encodeURIComponent(password)}@${host}:5432/${name}?sslmode=verify-full&sslrootcert=/etc/ssl/rds.pem`;
/** The address of a schema owner in the application database. */
export const ownerAddress = (role: "auth_owner" | "app_owner") => address(role, passwords[role] ?? "", database);
