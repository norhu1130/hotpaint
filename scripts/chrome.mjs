import { spawnSync } from "node:child_process"

// Headless Chrome 159 quits by itself after about 31 seconds, even on an empty page.
// Ten shards keep every browser below that. They share one work folder, so not in parallel.
const env = { ...process.env, HOTPAINT_BROWSER: "chrome" }
let failed = false
for (const shard of [
  "1/10",
  "2/10",
  "3/10",
  "4/10",
  "5/10",
  "6/10",
  "7/10",
  "8/10",
  "9/10",
  "10/10",
]) {
  const args = [
    "playwright",
    "test",
    "scenarios",
    "recipes",
    "traces",
    "--project=chromium",
    `--shard=${shard}`,
  ]
  if (spawnSync("npx", args, { env, stdio: "inherit" }).status !== 0) failed = true
}
process.exitCode = failed ? 1 : 0
