import type { Metadata } from "next";
import { env } from "@/server/env";
import "./globals.css";

export const metadata: Metadata = { title: { default: "SEO Agent Kit", template: "%s | SEO Agent Kit" }, robots: { index: false } };
export const dynamic = "force-dynamic";

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="skip" href="#content">
          Skip to the content
        </a>
        {env().INTEGRATION_MODE === "fixture" && (
          <p className="banner" style={{ maxWidth: "none" }}>
            Test mode. Google and AI provider data on this server is synthetic.
          </p>
        )}
        {children}
      </body>
    </html>
  );
}
