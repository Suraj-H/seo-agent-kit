import "server-only";
import { z } from "zod";

const schema = z
  .object({
    APP_ENV: z.enum(["local", "dev", "production"]),
    INTEGRATION_MODE: z.enum(["fixture", "live"]),
    BETTER_AUTH_URL: z.url(),
    BETTER_AUTH_SECRET: z.string().min(32),
    AUTH_DATABASE_URL: z.string().min(1),
    APP_DATABASE_URL: z.string().min(1),
    /** Set when the platform injects a password apart from the address. */
    AUTH_DATABASE_PASSWORD: z.string().optional(),
    APP_DATABASE_PASSWORD: z.string().optional(),
    TOKEN_KEY: z.base64().refine((v) => Buffer.from(v, "base64").length === 32, "must be 32 bytes in base64"),
    TOKEN_KEY_REFERENCE: z.string().default("local"),
    MAIL_SINK_DIR: z.string().optional(),
    /** The load balancer's subnets. Without them, a client could choose its own address for rate limits. */
    TRUSTED_PROXIES: z
      .string()
      .default("")
      .transform((v) =>
        v
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
      ),
    FIXTURE_URL: z.string().optional(),
    /** Set by `pnpm dev:google`, where a local link to real Google data stands in the fixtures' place. */
    FIXTURE_IS_REAL_GOOGLE: z.string().optional(),
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    BILLING_WEBHOOK_SECRET: z.string().min(32).optional(),
  })
  .superRefine((env, ctx) => {
    const need = (ok: unknown, message: string) => {
      if (!ok) ctx.addIssue({ code: "custom", message });
    };
    if (env.INTEGRATION_MODE === "live")
      need(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET, "Live mode needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET");
    else {
      need(env.APP_ENV !== "production", "Fixture mode is not allowed in production");
      need(env.FIXTURE_URL?.startsWith("http://127.0.0.1:"), "FIXTURE_URL must point to 127.0.0.1");
    }
    if (env.APP_ENV !== "local") need(env.FIXTURE_IS_REAL_GOOGLE !== "true", "The local Google link is for local use only");
    if (env.APP_ENV !== "local") need(env.TRUSTED_PROXIES.length, "TRUSTED_PROXIES must list the load balancer subnets");
    if (env.APP_ENV !== "local")
      need(!env.MAIL_SINK_DIR && env.BETTER_AUTH_URL.startsWith("https://"), "The mail sink and plain HTTP are for local use only");
  });

let cached: z.infer<typeof schema> | undefined;
/** Read on first use, so a production build needs no secrets. Error text names the fields, never their values. */
export function env() {
  if (!cached) {
    const result = schema.safeParse(process.env);
    if (!result.success)
      throw new Error(
        `Invalid configuration: ${result.error.issues.map((i) => [i.path.join("."), i.message].filter(Boolean).join(": ")).join("; ")}`,
      );
    cached = result.data;
  }
  return cached;
}
