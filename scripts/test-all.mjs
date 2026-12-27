import { spawn, spawnSync } from "node:child_process"
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { join, resolve } from "node:path"

/**
 * Runs everything that a release needs, or only the runs that are named:
 * `npm run test:all -- webkit vite6`. A run begins as soon as enough workers are free, and has
 * folders of its own, so none waits for the slowest and none overwrites the results of another.
 */

// Half of the cores, so that the computer stays usable. With more than there are cores, the
// cues are over before a test has looked at them.
const SLOTS = Math.max(1, Math.floor(availableParallelism() / 2))
const HALF = Math.max(1, Math.floor(SLOTS / 2))
const QUARTER = Math.max(1, Math.floor(HALF / 2))
const CUES = ["missed.spec", "live.spec", "scenarios.spec", "random.spec"]
/** @type {{ name: string, workers: number, env?: Record<string, string>, args: string[] }[]} */
const RUNS = [
  { name: "chromium", workers: SLOTS, args: ["--project=chromium"] },
  ...[
    { name: "next15", env: { HOTPAINT_NEXT: "15.3" }, args: CUES },
    { name: "firefox", env: { HOTPAINT_BROWSER: "firefox" }, args: CUES },
    {
      name: "webkit",
      env: { HOTPAINT_BROWSER: "webkit" },
      args: ["styles.spec", "live.spec", "missed.spec", "random.spec"],
    },
    { name: "vite6", workers: QUARTER, env: { HOTPAINT_VITE: "6" }, args: ["vite.spec"] },
    { name: "vite7", workers: QUARTER, env: { HOTPAINT_VITE: "7" }, args: ["vite.spec"] },
  ].map((run) => ({ workers: HALF, ...run, args: [...run.args, "--project=chromium"] })),
  // Its samples mean something only without other work on the computer.
  { name: "timing", workers: SLOTS, args: ["--project=timing", "--no-deps"] },
]

const names = process.argv.slice(2)
const unknown = names.filter((name) => !RUNS.some((run) => run.name === name))
if (unknown.length > 0) {
  console.error(
    `No such run: ${unknown.join(", ")}. There are ${RUNS.map((r) => r.name).join(", ")}`,
  )
  process.exit(1)
}
const waiting = RUNS.filter(({ name }) => names.length === 0 || names.includes(name))
const root = resolve(import.meta.dirname, "..")
const results = join(root, "evidence/test-all")
// Short, as the path of a socket on macOS has at most 104 characters. Nuxt opens one in there.
const temporary = mkdtempSync(join(tmpdir(), "hp-"))
// Also when packing fails or a run is stopped.
process.once("exit", () => rmSync(temporary, { recursive: true, force: true }))
const began = performance.now()
const since = (/** @type {number} */ start) =>
  `${((performance.now() - start) / 60_000).toFixed(1)} min`

const packed = spawnSync("npm", ["pack", "--json", "--pack-destination", temporary], {
  cwd: root,
  encoding: "utf8",
})
if (packed.status !== 0) {
  console.error(packed.stderr)
  process.exit(1)
}
const { filename } = JSON.parse(packed.stdout.slice(packed.stdout.indexOf("[\n")))[0]

/** @type {Set<import("node:child_process").ChildProcess>} */
const running = new Set()
let free = SLOTS
let failed = false

function next() {
  while (waiting.length > 0 && waiting[0].workers <= free) start(waiting.shift())
  if (running.size > 0) return
  console.log(`${failed ? "Failed" : "All passed"} in ${since(began)}. Logs: ${results}`)
  process.exitCode = failed ? 1 : 0
}

/** @param {(typeof RUNS)[number]} run */
function start({ name, workers, env, args }) {
  free -= workers
  const folder = join(results, name)
  const work = join(temporary, String(RUNS.findIndex((run) => run.name === name)))
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
  mkdirSync(work)
  const path = join(folder, "run.log")
  const log = createWriteStream(path)
  const at = performance.now()
  const own = [`--workers=${workers}`, `--output=${join(folder, "tests")}`, "--reporter=list"]
  const child = spawn("npx", ["playwright", "test", ...args, ...own], {
    cwd: root,
    env: { ...process.env, ...env, TMPDIR: work, HOTPAINT_TARBALL: join(temporary, filename) },
    stdio: ["ignore", "pipe", "pipe"],
  })
  running.add(child)
  child.stdout.pipe(log, { end: false })
  child.stderr.pipe(log, { end: false })
  child.once("close", (code) => {
    running.delete(child)
    free += workers
    if (code !== 0) failed = true
    log.end(() => {
      const lines = readFileSync(path, "utf8").split("\n")
      const counts = lines.filter((line) =>
        /^ {2}\d+ (passed|failed|flaky|skipped|did not run)/.test(line),
      )
      console.log(`${name}: ${counts.map((line) => line.trim()).join(", ")} (${since(at)})`)
      for (const line of lines) if (/^\s+✘/.test(line)) console.log(line)
      next()
    })
  })
}

for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM"]))
  process.once(signal, () => {
    waiting.length = 0
    failed = true
    for (const child of running) child.kill(signal)
  })
next()
