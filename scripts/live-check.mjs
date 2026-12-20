/**
 * Gate G1: real Claude Code edits in a disposable app, observed in real Chrome.
 *
 *   node scripts/live-check.mjs                Prepare the app, then edit it from your own session
 *   node scripts/live-check.mjs --run-claude   Also start `claude -p` twice (uses your account)
 *
 * Only reduced events and overlay measurements are stored, never prompts or source.
 */
import { chromium } from "@playwright/test"
import { spawn, spawnSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const repo = resolve(import.meta.dirname, "..")
const work = join(tmpdir(), "hotpaint-live")
const app = join(work, "app")
const out = join(repo, "evidence/live")
const runClaude = process.argv.includes("--run-claude")

const TASKS = [
  {
    id: "heading",
    prompt:
      "Use Edit to replace only the visible heading Build faster with Build something amazing in app/Hero.tsx. Leave everything else unchanged.",
    done: () => document.querySelector("h1")?.textContent === "Build something amazing",
  },
  {
    id: "alignment",
    prompt:
      "Change only the CTA container alignment in app/Hero.tsx from flex-start to flex-end using Edit.",
    done: () => document.querySelector("button").getBoundingClientRect().x > 600,
  },
]

function sh(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" })
  if (result.status !== 0) throw new Error(`${command} failed\n${result.stdout}${result.stderr}`)
  return result.stdout
}

rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
mkdirSync(out, { recursive: true })
sh("npm", ["pack", "--pack-destination", work], repo)
const tarball = join(work, "hotpaint-0.1.0.tgz")
cpSync(join(repo, "playground/next-app"), app, {
  recursive: true,
  filter: (path) => !/\/(node_modules|\.next)$/.test(path),
})
sh("npm", ["install"], app)
sh("npm", ["exec", "--yes", "--package", tarball, "--", "hotpaint", "init", "--from", tarball], app)

const cli = join(app, "node_modules/hotpaint/dist/cli.cjs")
const dev = spawn(process.execPath, [cli, "dev", "--", "next", "dev", "-p", "0"], { cwd: app })
const devClosed = new Promise((done) => dev.once("close", done))
const url = await new Promise((found, failed) => {
  let log = ""
  const read = (chunk) => {
    log += chunk
    const match = /Local:\s+(http:\S+)/.exec(log)
    if (match && log.includes("Ready")) found(match[1])
  }
  dev.stdout.on("data", read)
  dev.stderr.on("data", read)
  void devClosed.then(() => failed(new Error(log)))
})

const browser = await chromium.launch({ channel: "chrome", headless: runClaude })
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  recordVideo: { dir: work, size: { width: 1280, height: 800 } },
})
const page = await context.newPage()
const events = []
page.on("websocket", (socket) =>
  socket.on("framereceived", ({ payload }) => {
    const message = socket.url().includes("/v1/live") ? JSON.parse(String(payload)) : null
    if (message?.type !== "event") return
    const { phase, tool, op, oldTextHint } = message.event
    events.push({ phase, tool, op, hinted: oldTextHint !== undefined, at: Date.now() })
  }),
)
await page.addInitScript(() => {
  window.samples = []
  const shown = (node) => node && getComputedStyle(node).display !== "none"
  const read = () => {
    const root = document.querySelector("hotpaint-overlay")?.shadowRoot
    const box = root?.querySelector(".selection")?.getBoundingClientRect()
    const button = document.querySelector("button")?.getBoundingClientRect()
    window.samples.push({
      at: Date.now(),
      heading: document.querySelector("h1")?.textContent,
      buttonX: button?.x,
      tag: shown(root?.querySelector(".tag")),
      pointer: shown(root?.querySelector(".pointer")),
      outline: shown(root?.querySelector(".selection"))
        ? [box.x, box.y, box.width, box.height]
        : null,
    })
    requestAnimationFrame(read)
  }
  read()
})

const results = []
let failure = null
try {
  await page.goto(url)
  await page.locator("hotpaint-overlay .chip", { hasText: "Connected" }).waitFor()
  await page.locator("button", { hasText: "Get started" }).click()
  await page.waitForTimeout(2000)
  if (!runClaude) console.log(`\nStart Claude Code in this folder:\n  cd "${app}" && claude\n`)

  for (const task of TASKS) {
    const started = Date.now()
    const eventsBefore = events.length
    const source = readFileSync(join(app, "app/Hero.tsx"), "utf8")
    await page.screenshot({ path: join(out, `${task.id}-before.png`) })
    let claude = null
    if (runClaude) {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !/^CLAUDE(CODE|_CODE_)/.test(name)),
      )
      claude = spawn("claude", ["-p", task.prompt, "--allowedTools", "Read,Edit"], {
        cwd: app,
        env,
        stdio: ["ignore", "ignore", "inherit"],
      })
    } else console.log(`Ask Claude:\n  ${task.prompt}\n`)
    const exited = claude && new Promise((done) => claude.once("close", done))

    const during = page
      .waitForFunction(
        (from) => window.samples.some((s) => s.at > from && s.pointer && s.outline),
        started,
        { timeout: 600_000 },
      )
      .then(() => page.screenshot({ path: join(out, `${task.id}-during.png`) }))
    await page.waitForFunction(task.done, null, { timeout: 600_000 })
    await Promise.race([during, page.waitForTimeout(6000)])
    await exited
    await page.waitForTimeout(2500)
    await page.screenshot({ path: join(out, `${task.id}-after.png`) })

    const samples = await page.evaluate(
      (from) => window.samples.filter((s) => s.at > from),
      started,
    )
    const first = samples[0]
    const changed = samples.find((s) => s.heading !== first.heading || s.buttonX !== first.buttonX)
    const cue = samples.find((s) => s.tag && s.pointer)
    const after = readFileSync(join(app, "app/Hero.tsx"), "utf8").split("\n")
    results.push({
      task: task.id,
      linesChanged: source.split("\n").filter((line, i) => line !== after[i]).length,
      events: events.slice(eventsBefore).map(({ at, ...event }) => ({
        ...event,
        msFromChange: changed ? at - changed.at : null,
      })),
      namedCue: cue !== undefined,
      msChangeToCue: cue && changed ? cue.at - changed.at : null,
      outline: samples.find((s) => s.pointer && s.outline)?.outline ?? null,
      idleAfterwards: !samples.at(-1).tag && !samples.at(-1).outline,
    })
  }
  await page.locator("button", { hasText: "Get started" }).click()
  results.push({ task: "final click", clicks: await page.locator("output").textContent() })
} catch (error) {
  failure = error
} finally {
  const video = page.video()
  await context.close()
  await video?.saveAs(join(out, "live.webm"))
  await browser.close()
  dev.kill("SIGINT")
  await devClosed
}
const version = spawnSync("claude", ["--version"], { encoding: "utf8" }).stdout.trim()
const report = { mode: runClaude ? "claude -p" : "manual session", claude: version, results }
writeFileSync(join(out, "result.json"), `${JSON.stringify(report, null, 2)}\n`)
console.log(JSON.stringify(report, null, 2))
if (failure) throw failure
