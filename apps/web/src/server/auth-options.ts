import type { BetterAuthOptions } from "better-auth";

export type AuthMail = { to: string; subject: string; text: string };

/** Shared by the web app and the migration generator, so the schema always matches the runtime. */
export function authOptions(sendMail: (mail: AuthMail) => Promise<void>) {
  return {
    appName: "SEO Agent Kit",
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 30 * 60,
      sendResetPassword: async ({ user, url }) => {
        await sendMail({ to: user.email, subject: "Reset your password", text: `Reset your password within 30 minutes:\n${url}` });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      expiresIn: 60 * 60,
      autoSignInAfterVerification: false,
      sendVerificationEmail: async ({ user, url }) => {
        await sendMail({
          to: user.email,
          subject: "Verify your email address",
          text: `Verify your email address within one hour:\n${url}`,
        });
      },
    },
    session: {
      expiresIn: 7 * 24 * 60 * 60,
      // A fixed week. The cookie cannot be renewed while a page renders, so a longer row would only outlive it.
      disableSessionRefresh: true,
      freshAge: 15 * 60,
      // Every request reads the session row, so revocation takes effect immediately.
      cookieCache: { enabled: false },
    },
    rateLimit: { enabled: true, storage: "database", window: 60, max: 100 },
    telemetry: { enabled: false },
  } satisfies BetterAuthOptions;
}
