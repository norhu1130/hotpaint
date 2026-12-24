/**
 * Records docs/assets/demo.gif: `node scripts/record-readme.mjs`. Needs ffmpeg.
 *
 * It installs the current build into a temporary copy of the playground, adds the page in
 * playground/ferry, and edits that page four times while a browser is recorded. The edits are
 * real, the hook events around them are the ones Claude Code would send. No agent is involved.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "@playwright/test"
import { connect, editAs, pack, prepare, repo, sh, startDev } from "./playground.mjs"

const work = join(tmpdir(), "hotpaint-readme")
const app = join(work, "app")
const frames = join(work, "frames")
const FILE = "app/ferry/page.tsx"
const SIZE = { width: 960, height: 540 }

/** The replacements of each edit, and how long to wait after it. */
const EDITS = [
  [[["Ferry tickets", "On the island by lunch"]], 2300],
  [[['justifyContent: "flex-start"', 'justifyContent: "space-between"']], 2000],
  [
    [
      ['color: "#ffffff"', 'color: "#17302f"'],
      ['backgroundColor: "#17302f"', 'backgroundColor: "#f2c14e"'],
    ],
    2000,
  ],
  [[["gap: 2 }", "gap: 16 }"]], 2600],
]

const wait = (ms) => new Promise((done) => setTimeout(done, ms))

const tarball = pack(work)
prepare(app)
cpSync(join(repo, "playground/ferry"), join(app, "app/ferry"), { recursive: true, force: true })
// The round Next.js button would sit in the corner of the recording.
const config = readFileSync(join(repo, "playground/next-app/next.config.ts"), "utf8")
writeFileSync(
  join(app, "next.config.ts"),
  config.replace("= {\n", "= {\n  devIndicators: false,\n"),
)
connect(app, tarball)
const { dev, url } = await startDev(app)

async function edit(changes) {
  const path = join(app, FILE)
  let text = readFileSync(path, "utf8")
  for (const [from, to] of changes) {
    if (text.split(from).length !== 2) throw new Error(`Not exactly once in the page: ${from}`)
    text = text.replace(from, to)
  }
  await editAs("claude", app, FILE, text)
}

let browser
try {
  browser = await chromium.launch({ args: ["--force-device-scale-factor=2"] })
  const page = await browser.newPage({ viewport: SIZE, deviceScaleFactor: 2 })
  await page.addInitScript(() => {
    try {
      // Hotpaint stays out of automated browsers otherwise.
      localStorage.setItem("hotpaint:motion", "on")
    } catch {}
  })
  await page.goto(`${url}/ferry`)
  await page.getByText("Connected").waitFor()
  await wait(2500)

  rmSync(frames, { recursive: true, force: true })
  mkdirSync(frames)
  const shots = []
  const cdp = await page.context().newCDPSession(page)
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {})
    const name = join(frames, `${String(shots.length).padStart(4, "0")}.jpg`)
    writeFileSync(name, Buffer.from(data, "base64"))
    shots.push({ name, at: metadata.timestamp })
  })
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 95 })
  await wait(900)
  for (const [changes, pause] of EDITS) {
    await edit(changes)
    await wait(pause)
  }
  await cdp.send("Page.stopScreencast")
  const end = Date.now() / 1000

  // Frames arrive only when something moved, so each one is shown until the next.
  const list = shots.map(
    ({ name, at }, i) => `file '${name}'\nduration ${((shots[i + 1]?.at ?? end) - at).toFixed(4)}`,
  )
  writeFileSync(join(work, "frames.txt"), `${list.join("\n")}\nfile '${shots.at(-1).name}'\n`)
  const gif = join(repo, "docs/assets/demo.gif")
  const filter =
    "fps=20,scale=1280:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160[p];[b][p]paletteuse=dither=none:diff_mode=rectangle"
  const input = ["-f", "concat", "-safe", "0", "-i", join(work, "frames.txt")]
  sh("ffmpeg", ["-v", "error", "-y", ...input, "-filter_complex", filter, gif], repo)
  console.log(`${shots.length} frames, ${(end - shots[0].at).toFixed(1)} s, ${gif}`)
} finally {
  await browser?.close()
  dev.kill("SIGINT")
}
