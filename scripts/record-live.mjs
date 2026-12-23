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
import { cpSync, mkdirSync, readFileSync, rmSync, watch, writeFileSync, existsSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"

const repo = resolve(import.meta.dirname, "..")
const work = join(tmpdir(), "hotpaint-record")
const app = join(work, "app")
const out = join(repo, "tests/traces")
const log = join(work, "hooks.jsonl")

/** Requests the way a person types them. The tools are Claude's choice. */
const TASKS = [
  { id: "heading", route: "/", target: "h1", prompt: "히어로 제목을 '더 빠르게 만들기'로 바꿔줘" },
  {
    id: "button",
    route: "/",
    target: "button",
    prompt: "히어로 버튼을 오른쪽으로 정렬하고 배경을 파란색으로 바꿔줘",
  },
  {
    id: "sed",
    route: "/",
    target: "button",
    prompt:
      "sed 명령으로 app/Hero.tsx 의 버튼 문구 Get started 를 '시작하기'로 바꾸고, 끝나면 npx tsc --noEmit 도 돌려줘",
  },
  {
    id: "redesign",
    route: "/",
    target: "h1",
    prompt:
      "첫 화면 히어로 섹션을 베이커리 홈페이지처럼 다시 디자인해줘. 문구도 한국어로 새로 써줘",
  },
  {
    id: "spacing",
    route: "/recipes",
    target: "#card",
    prompt: "/recipes 페이지에서 카드(#card)를 더 크게 하고 모서리를 둥글게 해줘",
  },
  {
    id: "css",
    route: "/styles",
    target: "main *",
    prompt: "/styles 페이지의 CSS 모듈에서 카드 색을 초록 계열로 바꿔줘",
  },
]
/** Edits that push other elements. `follow` is one of those, which has to make room. Check only. */
const PUSHING = [
  {
    id: "list",
    route: "/list",
    follow: "li:last-child p",
    prompt:
      "/list 페이지 목록에서 Rye 항목 바로 앞에 'Wheat' 항목을 같은 모양으로 추가해줘. 설명은 'Wheat at 9 pm'으로",
  },
  {
    id: "panel",
    route: "/live",
    follow: "#after",
    prompt:
      "/live 페이지의 #panel 상자 안 두 문단 사이에 'New in the panel' 이라는 문단을 하나 추가해줘",
  },
  {
    id: "mixed",
    route: "/live",
    follow: "#after",
    prompt:
      "/live 페이지 #mixed 문단에서 굵은 글자 뒤의 'plain end.' 를 'plain end with quite a few more words than it had.' 로 바꿔줘",
  },
  {
    id: "several",
    route: "/live",
    follow: "#after",
    prompt:
      "/live 페이지에서 #below 문단 위에 'Brand new line' 문단을 추가하고, #panel 안 첫 문단 글자색을 빨간색으로 바꿔줘. 파일은 한 번에 고쳐줘",
  },
]
const check = process.argv.includes("--check")
const hidden = process.argv.includes("--hidden")
const wanted = process.argv.slice(2).filter((arg) => !arg.startsWith("--"))
const tasks = [...TASKS, ...(check ? PUSHING : [])].filter(
  (task) => wanted.length === 0 || wanted.includes(task.id),
)

function sh(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" })
  if (result.status !== 0) throw new Error(`${command} failed\n${result.stdout}${result.stderr}`)
  return result.stdout
}
const copyApp = () =>
  cpSync(join(repo, "playground/next-app/app"), join(app, "app"), { recursive: true, force: true })

rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
mkdirSync(out, { recursive: true })
sh("npm", ["pack", "--pack-destination", work], repo)
const { version } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"))
const tarball = join(work, `hotpaint-${version}.tgz`)
cpSync(join(repo, "playground/next-app"), app, {
  recursive: true,
  filter: (path) => !/\/(node_modules|\.next)$/.test(path),
})
sh("npm", ["install"], app)
sh("npm", ["exec", "--yes", "--package", tarball, "--", "hotpaint", "init", "--from", tarball], app)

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

const cli = join(app, "node_modules/hotpaint/dist/cli.cjs")
const dev = spawn(process.execPath, [cli, "dev", "--", "next", "dev", "-p", "0"], { cwd: app })
const devClosed = new Promise((done) => dev.once("close", done))
const url = await new Promise((found, failed) => {
  let text = ""
  const read = (chunk) => {
    text += chunk
    const match = /Local:\s+(http:\S+)/.exec(text)
    if (match && text.includes("Ready")) found(match[1])
  }
  dev.stdout.on("data", read)
  dev.stderr.on("data", read)
  void devClosed.then(() => failed(new Error(text)))
})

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
    copyApp()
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
    `evidence/live-${[check ? (hidden ? "hidden" : "check") : "record", ...wanted].join("-")}.json`,
  ),
  `${JSON.stringify({ claude, summary }, null, 2)}\n`,
)
process.exit(0)
