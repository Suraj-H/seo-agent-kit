import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  workers: 1,
  timeout: 45_000,
  forbidOnly: true,
  reporter: "line",
  outputDir: "test-results",
  expect: { timeout: 10_000 },
  use: {
    baseURL: process.env.E2E_URL,
    channel: process.env.CI ? undefined : "chrome",
    screenshot: "only-on-failure",
    trace: "off",
    timezoneId: "Asia/Kolkata",
    locale: "en-IN",
  },
});
