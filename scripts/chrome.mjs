import { spawnSync } from "node:child_process"

// Headless Chrome 159 quits by itself after about 31 seconds, even on an empty page.
// Three shards keep every browser below that. They share one work folder, so not in parallel.
const env = { ...process.env, HOTPAINT_BROWSER: "chrome" }
let failed = false
for (const shard of ["1/3", "2/3", "3/3"]) {
  const args = ["playwright", "test", "scenarios", "--project=chromium", `--shard=${shard}`]
  if (spawnSync("npx", args, { env, stdio: "inherit" }).status !== 0) failed = true
}
process.exitCode = failed ? 1 : 0
