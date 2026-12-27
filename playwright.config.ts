import { availableParallelism } from "node:os"
import { defineConfig } from "@playwright/test"

const browser = process.env.HOTPAINT_BROWSER

/**
 * Headless Chromium draws with the CPU unless it is told to use the graphics of a Mac. WebKit uses
 * them anyway, and Firefox without a window never does, whatever its preferences say.
 */
const gpu =
  process.platform === "darwin" && !process.env.CI
    ? ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"]
    : []

export default defineConfig({
  testDir: "tests/e2e",
  outputDir: "test-results/browser",
  globalSetup: "./tests/e2e/setup.ts",
  timeout: 60_000,
  expect: { timeout: 8000 },
  fullyParallel: true,
  // Every worker has a browser and a dev server of its own. Half of the cores leave the computer
  // usable, and more of them only slow each other down until the hooks come too late.
  workers: process.env.CI ? 2 : Math.max(1, Math.floor(availableParallelism() / 2)),
  // There a dev server can need more than the 3.5 seconds in which a change counts as that of an
  // edit. What passes only the second time is reported as flaky.
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["json", { outputFile: "test-results/e2e-results.json" }]],
  projects: [
    { name: "chromium", testIgnore: /timing|motion/ },
    // Timing samples are only meaningful without other work on the machine.
    { name: "timing", testMatch: /timing|motion/, dependencies: ["chromium"], workers: 1 },
  ],
  use: {
    viewport: { width: 1280, height: 800 },
    // A trace of every test costs about a seventh of the CPU. `--trace=on` brings it back.
    trace: process.env.CI ? "retain-on-failure" : "off",
    ...(browser === "webkit" || browser === "firefox"
      ? { browserName: browser }
      : { channel: browser, launchOptions: { args: gpu } }),
  },
})
