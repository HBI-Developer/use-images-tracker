import { defineConfig } from "@playwright/test";

const viewport = { width: 1280, height: 720 };
const isCi = Boolean(
  (
    globalThis as {
      process?: { env?: Record<string, string | undefined> };
    }
  ).process?.env?.CI,
);

export default defineConfig({
  testDir: "./test/browser",
  fullyParallel: false,
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: "list",
  use: {
    baseURL: "http://localhost:4173",
    viewport,
    trace: "retain-on-failure",
  },
  webServer: {
    command: "node test/browser/server.mjs",
    url: "http://localhost:4173/__api/health",
    reuseExistingServer: !isCi,
    timeout: 30_000,
  },
  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium", viewport },
      testMatch: /.*\.spec\.ts/,
    },
    {
      name: "firefox",
      use: { browserName: "firefox", viewport },
      testMatch: /matrix\.spec\.ts/,
    },
    {
      name: "webkit",
      use: { browserName: "webkit", viewport },
      testMatch: /matrix\.spec\.ts/,
    },
  ],
});
