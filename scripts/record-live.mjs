/**
 * Record real Claude Code sessions in a disposable app: every hook payload and every change
 * of a UI file, with times. The traces are replayed by tests/e2e/traces.spec.ts, so that the
 * tests come from what Claude really does and not from what was assumed.
 *
 *   node scripts/record-live.mjs [id ...]            Record traces. Uses your Claude account
 *   node scripts/record-live.mjs --check [id ...]    Only report whether cues appeared
 *   node scripts/record-live.mjs --check --hidden    The same with the tab hidden meanwhile
 *
 * The app is a copy of the playground. Nothing of the developer's own projects is stored.
 */
import { chromium } from "@playwright/test"
import { spawn, spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, rmSync, watch, writeFileSync, existsSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, relative } from "node:path"
import { connect, pack, prepare, repo, resetPages, startDev } from "./playground.mjs"

const work = join(tmpdir(), "hotpaint-record")
const app = join(work, "app")
const out = join(repo, "tests/traces")
const log = join(work, "hooks.jsonl")

/** Requests the way a person types them. The tools are Claude's choice. */
const TASKS = [
  { id: "heading", route: "/", target: "h1", prompt: "change the hero heading to 'Ship it today'" },
  {
    id: "button",
    route: "/",
    target: "button",
    prompt: "align the hero button to the right and make its background blue",
  },
  {
    id: "sed",
    route: "/",
    target: "button",
    prompt:
      "use sed to change the button text Get started in app/Hero.tsx to 'Start now', then run npx tsc --noEmit",
  },
  {
    id: "redesign",
    route: "/",
    target: "h1",
    prompt:
      "redesign the hero section of the first page like the home page of a bakery, with new words",
  },
  {
    id: "spacing",
    route: "/recipes",
    target: "#card",
    prompt: "make the card (#card) on /recipes bigger and round its corners",
  },
  {
    id: "css",
    route: "/styles",
    target: "main *",
    prompt: "change the card color to a green in the CSS module of the /styles page",
  },
]
/** Edits that push other elements. `follow` is one of those, which has to make room. Check only. */
const PUSHING = [
  {
    id: "list",
    route: "/list",
    follow: "li:last-child p",
    prompt:
      "in the list on /list, add a 'Wheat' item of the same shape right before Rye, described as 'Wheat at 9 pm'",
  },
  {
    id: "panel",
    route: "/live",
    follow: "#after",
    prompt:
      "on /live, add a paragraph 'New in the panel' between the two paragraphs in the #panel box",
  },
  {
    id: "mixed",
    route: "/live",
    follow: "#after",
    prompt:
      "in the #mixed paragraph on /live, change 'plain end.' after the bold words to 'plain end with quite a few more words than it had.'",
  },
  {
    id: "several",
    route: "/live",
    follow: "#after",
    prompt:
      "on /live, add a paragraph 'Brand new line' above #below and make the first paragraph in #panel red, in one edit of the file",
  },
]
const check = process.argv.includes("--check")
const hidden = process.argv.includes("--hidden")
const wanted = process.argv.slice(2).filter((arg) => !arg.startsWith("--"))
const tasks = [...TASKS, ...(check ? PUSHING : [])].filter(
  (task) => wanted.length === 0 || wanted.includes(task.id),
)

rmSync(work, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const tarball = pack(work)
prepare(app)
connect(app, tarball)

// A second hook, for the recording only: the raw payload of every event.
writeFileSync(
  join(work, "rec.cjs"),
  `let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{require("fs").appendFileSync(${JSON.stringify(log)},JSON.stringify({at:Date.now(),payload:JSON.parse(s)})+"\\n")})`,
)
const settingsPath = join(app, ".claude/settings.local.json")
const settings = JSON.parse(readFileSync(settingsPath, "utf8"))
for (const event of ["PreToolUse", "PostToolUse", "PostToolUseFailure", "UserPromptSubmit", "Stop"])
  (settings.hooks[event] ??= []).push({
    ...(event.includes("Tool") ? { matcher: "" } : {}),
    hooks: [{ type: "command", command: `node "${join(work, "rec.cjs")}"`, async: true }],
  })
writeFileSync(settingsPath, JSON.stringify(settings, null, 2))

const { dev, url, closed: devClosed } = await startDev(app)

// File contents as they change, which no hook reports for a shell command.
const known = new Map()
let files = []
let recording = false
watch(join(app, "app"), { recursive: true }, (_, name) => {
  if (!name || !/\.(tsx?|jsx?|css|mdx)$/.test(name) || /(^|\/)\./.test(name)) return
  const path = join(app, "app", name)
  const content = existsSync(path) ? readFileSync(path, "utf8") : null
  if (known.get(name) === content) return
  known.set(name, content)
  if (recording) files.push({ at: Date.now(), type: "file", path: join("app", name), content })
})

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
await page.addInitScript(() => {
  try {
    // Hotpaint stays out of automated browsers otherwise.
    localStorage.setItem("hotpaint:motion", "on")
  } catch {}
})
await page.addInitScript(() => {
  window.samples = []
  const shown = (node) => node && getComputedStyle(node).display !== "none"
  const read = () => {
    const root = document.querySelector("hotpaint-overlay")?.shadowRoot
    window.samples.push({
      at: Date.now(),
      tag: Boolean(shown(root?.querySelector(".tag"))),
      y: window.follow && document.querySelector(window.follow)?.getBoundingClientRect().y,
      outlines: [...(root?.querySelectorAll(".selection") ?? [])].filter(shown).length,
    })
    requestAnimationFrame(read)
  }
  read()
})

const see = (state) =>
  page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { get: () => state, configurable: true })
    document.dispatchEvent(new Event("visibilitychange"))
  }, state)
const strip = (text) =>
  text
    .split(`/private${app}`)
    .join("$APP")
    .split(app)
    .join("$APP")
    .split(work)
    .join("$WORK")
    .split(homedir())
    .join("$HOME")
/** How the followed element got to its new place: in one jump or on a way of many frames. */
function pushed(samples) {
  const seen = samples.filter((s) => typeof s.y === "number")
  if (seen.length === 0) return null
  const steps = seen.slice(1).map((s, i) => ({ by: Math.abs(s.y - seen[i].y), tag: s.tag }))
  return {
    distance: Math.round(seen.at(-1).y - seen[0].y),
    largestStep: Math.round(Math.max(0, ...steps.map((step) => step.by)) * 10) / 10,
    movingFrames: steps.filter((step) => step.by > 0.05).length,
    onlyDuringCue: steps.every((step) => step.by <= 0.05 || step.tag),
  }
}
const summary = []
try {
  for (const task of tasks) {
    resetPages(app)
    await page.goto(url + task.route)
    await page.locator("hotpaint-overlay .chip", { hasText: "Connected" }).waitFor()
    await page.waitForTimeout(2500)
    writeFileSync(log, "")
    if (hidden) await see("hidden")
    if (task.follow) await page.evaluate((selector) => (window.follow = selector), task.follow)
    files = []
    recording = true
    const started = Date.now()
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !/^CLAUDE(CODE|_CODE_)/.test(name)),
    )
    const claude = spawn(
      "claude",
      ["-p", task.prompt, "--allowedTools", "Read,Edit,Write,Bash,Glob,Grep"],
      { cwd: app, env, stdio: ["ignore", "ignore", "inherit"] },
    )
    const code = await Promise.race([
      new Promise((done) => claude.once("close", done)),
      new Promise((done) => setTimeout(() => (claude.kill(), done("timeout")), 420_000)),
    ])
    if (hidden) await see("visible")
    await page.waitForTimeout(5000)
    recording = false
    const hooks = readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .map(({ at, payload }) => ({
        at,
        type: "hook",
        payload: {
          hook_event_name: payload.hook_event_name,
          ...(payload.tool_name ? { tool_name: payload.tool_name } : {}),
          ...(payload.tool_use_id ? { tool_use_id: payload.tool_use_id } : {}),
          ...(payload.duration_ms === undefined ? {} : { duration_ms: payload.duration_ms }),
          ...(payload.tool_input
            ? {
                tool_input: {
                  ...(payload.tool_input.file_path
                    ? { file_path: strip(payload.tool_input.file_path) }
                    : {}),
                  ...(payload.tool_input.command
                    ? { command: strip(payload.tool_input.command) }
                    : {}),
                  ...(payload.tool_input.run_in_background ? { run_in_background: true } : {}),
                },
              }
            : {}),
        },
      }))
    const items = [...hooks, ...files]
      .sort((a, b) => a.at - b.at)
      .map(({ at, ...item }) => ({ t: at - started, ...item }))
    const samples = await page.evaluate(
      (from) => window.samples.filter((s) => s.at > from),
      started,
    )
    const result = {
      exit: code,
      seconds: Math.round((Date.now() - started) / 1000),
      tools: hooks
        .filter((h) => h.payload.hook_event_name === "PreToolUse")
        .map((h) => h.payload.tool_name),
      filesChanged: [...new Set(files.map((f) => relative(".", f.path)))],
      namedCue: samples.some((s) => s.tag),
      trail: await page.evaluate(() => document.querySelector("hotpaint-overlay").trail ?? []),
      anyCue: samples.some((s) => s.outlines > 0),
      ...(task.follow ? { pushed: pushed(samples) } : {}),
    }
    summary.push({ task: task.id, ...result })
    console.log(JSON.stringify({ task: task.id, ...result }))
    if (check) continue
    const { trail, ...recordedWith } = result
    writeFileSync(
      join(out, `${task.id}.json`),
      `${JSON.stringify({ id: task.id, route: task.route, target: task.target, recordedWith, items })}\n`,
    )
  }
} finally {
  await browser.close()
  dev.kill("SIGINT")
  await devClosed
}
const claude = spawnSync("claude", ["--version"], { encoding: "utf8" }).stdout.trim()
writeFileSync(
  join(
    repo,
    `test-results/live-${[check ? (hidden ? "hidden" : "check") : "record", ...wanted].join("-")}.json`,
  ),
  `${JSON.stringify({ claude, summary }, null, 2)}\n`,
)
process.exit(0)
