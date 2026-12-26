import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests",
  testMatch: "*.spec.ts",
  outputDir: process.env.BASE_URL ? "test-results/remote" : "test-results/site",
  workers: 1,
  timeout: 60000,
  expect: { timeout: 20000 },
  use: {
    baseURL: process.env.BASE_URL || "http://127.0.0.1:4180/",
    channel: process.env.PW_CHANNEL,
    locale: "ru-RU",
    viewport: { width: 1440, height: 925 },
    trace: "retain-on-failure",
  },
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: "npm run preview",
        url: "http://127.0.0.1:4180/",
        reuseExistingServer: !process.env.CI,
      },
});
