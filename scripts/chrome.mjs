import { spawnSync } from "node:child_process"

// Headless Chrome 159 quits by itself after about 31 seconds, even on an empty page.
// Small shards keep every browser below that. They share one work folder, so not in parallel.
const SHARDS = 24
const env = { ...process.env, HOTPAINT_BROWSER: "chrome" }
let failed = false
for (let shard = 1; shard <= SHARDS; shard++) {
  const args = [
    "playwright",
    "test",
    "scenarios",
    "recipes",
    "traces",
    "live",
    "missed",
    "agents",
    "paint.spec",
    "--project=chromium",
    `--shard=${shard}/${SHARDS}`,
  ]
  if (spawnSync("npx", args, { env, stdio: "inherit" }).status !== 0) failed = true
}
process.exitCode = failed ? 1 : 0
