import "server-only";
import { betterAuth } from "better-auth";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { authOptions } from "./auth-options";
import { pool, transaction, type User } from "./db";
import { env } from "./env";
import { AppError } from "./errors";
import { sendMail } from "./mail";

function create() {
  const { APP_ENV, BETTER_AUTH_SECRET, BETTER_AUTH_URL, TRUSTED_PROXIES } = env();
  const options = authOptions(sendMail);
  return betterAuth({
    ...options,
    emailAndPassword: {
      ...options.emailAndPassword,
      // The reset link was opened from this address, so it proves the address as well as a verification link does. Without
      // this, someone who signs up with another person's address first would lock that person out.
      onPasswordReset: async ({ user }) => {
        await pool("auth").query('update "user" set "emailVerified" = true where id = $1', [user.id]);
      },
    },
    user: {
      deleteUser: {
        enabled: true,
        // Better Auth has its own deletion address, so the last-owner check must run here and not only in the form's action.
        beforeDelete: async (user) => {
          await transaction({ id: user.id, email: user.email }, null, (db) => db.query("select app.forget_member()"));
        },
      },
    },
    database: pool("auth"),
    secret: BETTER_AUTH_SECRET,
    baseURL: BETTER_AUTH_URL,
    trustedOrigins: [new URL(BETTER_AUTH_URL).origin],
    advanced: {
      useSecureCookies: APP_ENV !== "local",
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"], ...(TRUSTED_PROXIES.length ? { trustedProxies: TRUSTED_PROXIES } : {}) },
    },
    logger: { level: "error" },
  });
}
let instance: ReturnType<typeof create> | undefined;
export const auth = () => (instance ??= create());

export type SignedIn = User & { name: string; sessionStartedAt: Date };

/** The verified user of this request, or null. Reads the session row, so a revoked session fails at once. */
export const currentUser = cache(async (): Promise<SignedIn | null> => {
  const session = await auth().api.getSession({ headers: await headers() });
  if (!session?.user.emailVerified) return null;
  return {
    id: session.user.id,
    email: session.user.email.toLowerCase(),
    name: session.user.name,
    sessionStartedAt: session.session.createdAt,
  };
});

/** For pages: sends visitors to sign in. */
export async function pageUser(): Promise<SignedIn> {
  return (await currentUser()) ?? redirect("/sign-in");
}
/** For server actions and route handlers. */
export async function actionUser(): Promise<SignedIn> {
  const user = await currentUser();
  if (!user) throw new AppError("unauthenticated", "Your session has ended. Sign in again.");
  return user;
}
/** Sensitive changes need a sign-in from the last 15 minutes. */
export function requireFresh(user: SignedIn): void {
  if (Date.now() - user.sessionStartedAt.getTime() > 15 * 60 * 1000) {
    throw new AppError("forbidden", "Sign out and sign in again before you make this change.");
  }
}
