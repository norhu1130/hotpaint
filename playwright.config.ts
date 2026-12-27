import { availableParallelism } from "node:os"
import { defineConfig } from "@playwright/test"

const browser = process.env.HOTPAINT_BROWSER

export default defineConfig({
  testDir: "tests/e2e",
  outputDir: "evidence/test-results",
  globalSetup: "./tests/e2e/setup.ts",
  timeout: 60_000,
  expect: { timeout: 8000 },
  fullyParallel: true,
  // Most workers run a dev server of their own and wait a lot. The machines of GitHub are small,
  // and with nine of WebKit the hooks come too late.
  workers: process.env.CI ? 2 : Math.min(browser === "webkit" ? 5 : 9, availableParallelism() + 1),
  // There a dev server can need more than the 3.5 seconds in which a change counts as that of an
  // edit. What passes only the second time is reported as flaky.
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["json", { outputFile: "evidence/e2e-results.json" }]],
  projects: [
    { name: "chromium", testIgnore: /timing|motion/ },
    // Timing samples are only meaningful without other work on the machine.
    { name: "timing", testMatch: /timing|motion/, dependencies: ["chromium"], workers: 1 },
  ],
  use: {
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
    ...(browser === "webkit" || browser === "firefox"
      ? { browserName: browser }
      : { channel: browser }),
  },
})
