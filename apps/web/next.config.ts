import { join } from "node:path";
import type { NextConfig } from "next";

export default {
  output: "standalone",
  outputFileTracingRoot: join(import.meta.dirname, "../.."),
  turbopack: { root: join(import.meta.dirname, "../..") },
  poweredByHeader: false,
  reactStrictMode: true,
  // The rules for agents are in the AGENTS.md at the root. Without this, next dev writes a second one here.
  agentRules: false,
  serverExternalPackages: ["pg"],
  experimental: { serverActions: { bodySizeLimit: "7mb" }, agentUpgrade: false },
  headers: async () => [
    {
      source: "/(.*)",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        { key: "Strict-Transport-Security", value: "max-age=31536000" },
      ],
    },
  ],
} satisfies NextConfig;
