/**
 * A demo to click through: `npm run demo`.
 *
 * It copies the playground to a temporary folder, installs the current build, starts the app
 * and opens a page with one button per kind of change. A button edits a real source file and
 * sends the hook events Claude Code would send, exactly as the browser tests do. No Claude
 * session is involved, so this shows the cues and proves nothing about a real session:
 * `node scripts/record-live.mjs --check` does that.
 */
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connect, editAs, pack, prepare, resetPages, startDev } from "./playground.mjs"

const work = join(tmpdir(), "hotpaint-demo")
const app = join(work, "app")
const HERO = "app/Hero.tsx"
const PAGE = "app/recipes/page.tsx"
const LIVE = "app/live/page.tsx"
const LIST = "app/list/page.tsx"
const RYE = "        <li>\n          <h2>Rye</h2>"

/** Each step switches a piece of source between two versions, so every click animates. */
const STEPS = [
  {
    id: "text",
    label: "Text",
    route: "/",
    file: HERO,
    a: "Build faster",
    b: "Build something amazing",
  },
  { id: "move", label: "Move", route: "/", file: HERO, a: "flex-start", b: "flex-end" },
  { id: "color", label: "Color", route: "/", file: HERO, a: "#171717", b: "#4F46E5" },
  {
    id: "border",
    label: "Border",
    route: "/recipes",
    file: PAGE,
    a: "2px solid #171717",
    b: "2px solid #dc2626",
  },
  {
    id: "gradient",
    label: "Gradient",
    route: "/recipes",
    file: PAGE,
    a: "width: 240, height: 40 }}",
    b: 'width: 240, height: 40, backgroundImage: "linear-gradient(90deg, #f97316, #2563eb)" }}',
  },
  {
    id: "italic",
    label: "Italic",
    route: "/recipes",
    file: PAGE,
    a: "style={{ width: 240 }}>Plain words",
    b: 'style={{ width: 240, fontStyle: "italic", fontWeight: 700 }}>Plain words',
  },
  {
    id: "padding",
    label: "Padding",
    route: "/recipes",
    file: PAGE,
    a: 'padding: 8, background: "#eeeeee", width: 240',
    b: 'padding: 24, background: "#eeeeee", width: 240',
  },
  {
    id: "rotate",
    label: "Rotate",
    route: "/recipes",
    file: PAGE,
    a: 'style={{ width: 120, background: "#eeeeee" }}>Turned',
    b: 'style={{ width: 120, background: "#eeeeee", transform: "rotate(20deg)" }}>Turned',
  },
  {
    id: "reflow",
    label: "Rearrange",
    route: "/recipes",
    file: PAGE,
    a: 'justifyContent: "flex-start"',
    b: 'justifyContent: "flex-end"',
  },
  {
    id: "mark",
    label: "Emphasis",
    route: "/recipes",
    file: PAGE,
    a: "Marked words",
    b: "Marked phrase",
  },
  { id: "svg", label: "SVG", route: "/recipes", file: PAGE, a: 'r="10"', b: 'r="18"' },
  {
    id: "page",
    label: "Page background",
    route: "/recipes",
    file: "app/layout.tsx",
    a: "<body>",
    b: '<body style={{ background: "#fef3c7" }}>',
  },
  {
    id: "card",
    label: "Move a card",
    route: "/live",
    file: LIVE,
    a: '"flex-start"',
    b: '"flex-end"',
  },
  {
    id: "tint",
    label: "Card color",
    route: "/live",
    file: LIVE,
    a: 'background: "#eeeeee", padding: 12',
    b: 'background: "#fde68a", padding: 12',
  },
  {
    id: "size",
    label: "Size",
    route: "/live",
    file: LIVE,
    a: "width: 200, height: 40",
    b: "width: 320, height: 40",
  },
  { id: "gap", label: "Gap", route: "/live", file: LIVE, a: "gap: 8,", b: "gap: 32," },
  {
    id: "long",
    label: "Several lines",
    route: "/live",
    file: LIVE,
    a: "take two lines in a narrow column.",
    b: "take two lines in a narrow column. It now goes on for a while, so that it needs more lines than before.",
  },
  {
    id: "appear",
    label: "Add and remove",
    route: "/live",
    file: LIVE,
    a: "{/* slot */}",
    b: '<p key="fresh">Brand new line</p>',
  },
  {
    id: "panel",
    label: "Add to a box",
    route: "/live",
    file: LIVE,
    a: "{/* panel slot */}",
    b: '<p key="new">New in the panel</p>',
  },
  {
    id: "mixed",
    label: "Next to bold text",
    route: "/live",
    file: LIVE,
    a: "plain end.",
    b: "plain end with quite a few more words than it had.",
  },
  {
    id: "several",
    label: "Several places",
    route: "/live",
    file: LIVE,
    a: '      <p key="mixed" id="mixed" style={{ width: 260 }}>',
    b: '      <p key="extra">One more line</p>\n      <p key="mixed" id="mixed" style={{ width: 260, color: "#dc2626" }}>',
  },
  {
    id: "list",
    label: "List without keys",
    route: "/list",
    file: LIST,
    a: RYE,
    b: `        <li>\n          <h2>Wheat</h2>\n          <p>Wheat at 9 pm</p>\n        </li>\n${RYE}`,
  },
]

console.log("Preparing the demo app. The first run installs packages and takes a minute.")
const tarball = pack(work)
prepare(app)
resetPages(app)
connect(app, tarball)
const { dev, url } = await startDev(app)
// Compile the pages before anyone clicks.
for (const route of ["/", "/recipes", "/live", "/list"]) await fetch(url + route)

const AGENTS = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  gemini: "Gemini",
  opencode: "OpenCode",
}
async function run(step, agent) {
  const path = join(app, step.file)
  const text = readFileSync(path, "utf8")
  // The second version may contain the first, so it is looked for first.
  const [from, to] = text.includes(step.b) ? [step.b, step.a] : [step.a, step.b]
  if (!text.includes(from)) return false
  await editAs(agent, app, step.file, text.replace(from, to))
  return true
}

const page = `<!doctype html><meta charset="utf-8"><title>Hotpaint demo</title>
<style>
  html, body { margin: 0; height: 100%; font: 14px/1.4 system-ui, sans-serif; color: #171717; }
  body { display: grid; grid-template-rows: auto 1fr; }
  header { padding: 12px 16px; border-bottom: 1px solid #e5e5e5; background: #fafafa; }
  header p { margin: 0 0 10px; color: #525252; }
  nav { display: flex; flex-wrap: wrap; gap: 8px; }
  button { font: inherit; padding: 7px 14px; border-radius: 8px; border: 1px solid #d4d4d4; background: #fff; cursor: pointer; }
  select { font: inherit; padding: 7px 10px; border-radius: 8px; border: 1px solid #d4d4d4; background: #fff; }
  button:hover { border-color: #171717; }
  button.all { background: #171717; color: #fff; border-color: #171717; }
  button:disabled { opacity: 0.5; cursor: default; }
  iframe { width: 100%; height: 100%; border: 0; }
</style>
<header>
  <p>Each button edits a real source file, and Hotpaint shows the edit in the page below. Press it again to take the edit back. No agent runs here: a script makes the edits and the events of the hooks.</p>
  <nav>
    <select aria-label="Agent">${Object.entries(AGENTS)
      .map(([id, name]) => `<option value="${id}">${name}</option>`)
      .join("")}</select>
    <button class="all" data-id="all">Play all</button>
    <button data-id="reset">Reset</button>
    <button data-id="later" title="Press it, go to another tab within 5 seconds, and come back">Look away (edits in 5 s)</button>
    ${STEPS.map((step) => `<button data-id="${step.id}" data-route="${step.route}">${step.label}</button>`).join("")}
  </nav>
</header>
<iframe src="${url}/"></iframe>
<script>
  const frame = document.querySelector("iframe")
  const buttons = [...document.querySelectorAll("button")]
  const wait = (ms) => new Promise((done) => setTimeout(done, ms))
  let route = "/"
  async function open(button) {
    if (button.dataset.route !== route) {
      route = button.dataset.route
      frame.src = ${JSON.stringify(url)} + route
      await new Promise((done) => frame.addEventListener("load", done, { once: true }))
      // The page needs a still moment before it can tell a change from its own start.
      await wait(2500)
    }
  }
  async function play(button) {
    await open(button)
    await fetch("/run?id=" + button.dataset.id + "&agent=" + document.querySelector("select").value, { method: "POST" })
    await wait(2600)
  }
  for (const button of buttons)
    button.addEventListener("click", async () => {
      for (const other of buttons) other.disabled = true
      const steps = buttons.filter((other) => other.dataset.route)
      if (button.dataset.id === "reset") {
        await fetch("/reset", { method: "POST" })
        await wait(1500)
      } else if (button.dataset.id === "later") {
        const missed = ["tint", "mixed"].map((id) => steps.find((other) => other.dataset.id === id))
        const label = button.textContent
        await open(missed[0])
        for (let left = 5; left > 0; left--) {
          button.textContent = "Go to another tab: " + left
          await wait(1000)
        }
        button.textContent = label
        for (const item of missed) await play(item)
      } else for (const item of button.dataset.id === "all" ? steps : [button]) await play(item)
      for (const other of buttons) other.disabled = false
    })
</script>`

const server = createServer(async (request, response) => {
  const { pathname, searchParams } = new URL(request.url, "http://localhost")
  if (request.method === "POST" && pathname === "/reset") {
    // The developer's own save: Hotpaint stays silent for it.
    resetPages(app)
    response.writeHead(204).end()
  } else if (request.method === "POST" && pathname === "/run") {
    const step = STEPS.find((candidate) => candidate.id === searchParams.get("id"))
    const done = step
      ? await run(
          step,
          Object.keys(AGENTS).find((id) => id === searchParams.get("agent")) ?? "claude",
        )
      : false
    response.writeHead(done ? 204 : 404).end()
  } else if (pathname === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page)
  } else response.writeHead(404).end()
})
server.listen(0, "127.0.0.1", () => {
  const address = `http://127.0.0.1:${server.address().port}/`
  console.log(`\nDemo: ${address}\nPress Ctrl+C to stop.`)
  const opener =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open"
  if (!process.argv.includes("--no-open"))
    spawn(opener, [address], { stdio: "ignore", shell: true })
})

const stop = () => {
  server.close()
  dev.kill("SIGINT")
}
process.on("SIGINT", stop)
process.on("SIGTERM", stop)
dev.once("close", () => process.exit(0))
