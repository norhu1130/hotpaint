import { chromium, expect, test, type Page } from "@playwright/test"
import { spawn } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mustRun, REPO, WORK } from "./consumer"

test.skip(process.env.HOTPAINT_BROWSER === "webkit", "review drives a Chrome of its own")
test.setTimeout(120_000)

const CLI = join(REPO, "dist/cli.cjs")

function start(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const child = spawn(
    process.execPath,
    [CLI, "review", "--browser", chromium.executablePath(), ...args],
    { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] },
  )
  let output = ""
  child.stdout.on("data", (chunk) => (output += chunk))
  child.stderr.on("data", (chunk) => (output += chunk))
  const done = new Promise<{ status: number | null; output: string }>((resolve) =>
    child.once("close", (status) => resolve({ status, output })),
  )
  return { child, done, output: () => output }
}
const review = (cwd: string, args: string[], env?: NodeJS.ProcessEnv) => start(cwd, args, env).done

type Pages = Record<string, string | (() => string)>

/** Serves plain pages, so that only `review` itself is under test. */
async function site(pages: Pages): Promise<{ url: string; server: Server }> {
  const server = createServer((request, response) => {
    const page = pages[request.url ?? "/"]
    response.writeHead(page === undefined ? 404 : 200, { "content-type": "text/html" })
    response.end(`<!doctype html><html><body>${typeof page === "function" ? page() : page}`)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server }
}

async function compare(before: Pages, after: Pages, args: string[] = []) {
  mkdirSync(WORK, { recursive: true })
  const cwd = mkdtempSync(join(WORK, "review "))
  const [old, now] = [await site(before), await site(after)]
  const result = await review(cwd, ["--before", old.url, "--after", now.url, ...args])
  for (const { server } of [old, now]) {
    server.closeAllConnections()
    server.close()
  }
  const folder = join(cwd, "hotpaint-review")
  const report = existsSync(join(folder, "index.html"))
    ? readFileSync(join(folder, "index.html"), "utf8")
    : ""
  return { ...result, cwd, folder, report }
}

/** Share of the pixels that clearly differ between a frame of the animation and a picture. */
async function difference(page: Page, film: string, frame: "first" | "last", still: string) {
  // Pictures can only be decoded in a page that counts as secure.
  await page.route("http://localhost/", (route) =>
    route.fulfill({ contentType: "text/html", body: "" }),
  )
  await page.goto("http://localhost/")
  return page.evaluate(
    async ({ film, frame, still }) => {
      const open = async (data: string) => {
        const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
        const decoder = new ImageDecoder({ data: bytes, type: "image/webp" })
        await decoder.tracks.ready
        await decoder.completed
        return decoder
      }
      const pixels = (image: VideoFrame) => {
        const { displayWidth: width, displayHeight: height } = image
        const canvas = new OffscreenCanvas(width, height)
        const paint = canvas.getContext("2d")!
        paint.drawImage(image, 0, 0)
        return paint.getImageData(0, 0, width, height).data
      }
      const moving = await open(film)
      const { frameCount } = moving.tracks.selectedTrack!
      const { image } = await moving.decode({
        frameIndex: frame === "first" ? 0 : frameCount - 1,
      })
      const a = pixels(image)
      const b = pixels((await (await open(still)).decode()).image)
      let wrong = 0
      for (let i = 0; i < a.length; i += 4)
        if ([0, 1, 2].some((channel) => Math.abs(a[i + channel]! - b[i + channel]!) > 48)) wrong++
      return { share: wrong / (a.length / 4), frameCount, sameSize: a.length === b.length }
    },
    {
      frame,
      film: readFileSync(film).toString("base64"),
      still: readFileSync(still).toString("base64"),
    },
  )
}

const card = (title: string, price: string, look: string) =>
  `<article style="width:200px;background:#fff;${look}"><h3>${title}</h3><p>${price}</p><button style="background:#223;color:#fff">Buy</button></article>`

const shop = (parts: {
  title: string
  look: string
  price: string
  middle: string
  end: string
}) => `
  <style>body { margin: 40px; font: 16px sans-serif; background: #eef } button { transition: all 1s }</style>
  <h1>${parts.title}</h1>
  <div style="display:flex;gap:16px">
    ${card("Starter", "$9", parts.look)}${card("Team", parts.price, parts.look)}${card("Company", "$99", parts.look)}
  </div>
  <h2>Questions</h2>
  <p>How fast is it?</p>${parts.middle}<p>Do you ship abroad?</p>${parts.end}
  <footer>Dock Street</footer>`

const OLD = shop({
  title: "Send it today",
  look: "padding:12px",
  price: "$29",
  middle: "<p>Can I cancel?</p><p>Until the driver has left.</p>",
  end: "",
})
const NEW = shop({
  title: "Send it before noon",
  look: "padding:28px;border-radius:12px",
  price: "$25",
  middle: "",
  end: "<p>What about furniture?</p>",
}).replaceAll("background:#223", "background:#075")

test("R1 the animation begins with the old version and ends with the new one", async ({ page }) => {
  const { status, output, folder, report } = await compare({ "/": OLD }, { "/": NEW })
  expect(output).toContain("Report: hotpaint-review/index.html")
  expect(status).toBe(0)
  for (const words of [
    "“Send it today” → “Send it before noon”",
    "padding 12px → 28px",
    "“$29” → “$25”",
    "&lt;p&gt; “Can I cancel?”: removed",
    "&lt;p&gt; “What about furniture?”: added",
  ])
    expect(report).toContain(words)
  const film = join(folder, "1-changes.webp")
  const first = await difference(page, film, "first", join(folder, "1-before.webp"))
  const last = await difference(page, film, "last", join(folder, "1-after.webp"))
  expect(first.sameSize).toBe(true)
  expect(first.frameCount).toBeGreaterThan(20)
  expect(first.share).toBeLessThan(0.002)
  expect(last.share).toBeLessThan(0.002)
})

test("R2 a moved element, a new page, one that is gone and one that stays the same", async ({
  page,
}) => {
  const bar = (side: string) =>
    `<div style="display:flex;width:900px;justify-content:${side}"><button>Book</button></div>`
  let loads = 0
  const clock = () => `<h1>Same</h1><p>Load ${++loads}</p>`
  const { status, folder, output, report } = await compare(
    { "/": bar("flex-start"), "/gone": "<h1>Gone</h1>", "/clock": clock },
    { "/": bar("space-around"), "/new": "<h1>New</h1>", "/clock": clock },
    ["--pages", "/,/new", "--pages", "/gone,/clock"],
  )
  expect(output).toContain("/  1 change")
  expect(report).toContain("&lt;button&gt; “Book”: moved")
  expect(output).toContain("/new  Only the new version can be shown")
  expect(report).toContain("The old version answers with status 404.")
  expect(output).toContain("/gone  Only the old version can be shown")
  expect(report).toContain("1 place changes by itself on every load and is left out.")
  // A page that the new version cannot show is a problem that a script has to notice.
  expect(status).toBe(1)
  const film = join(folder, "1-changes.webp")
  const first = await difference(page, film, "first", join(folder, "1-before.webp"))
  expect(first.share).toBeLessThan(0.002)
  expect(readdirSync(folder)).not.toContain("4-changes.webp")
})

test("R3 changes further down are scrolled to", async () => {
  const long = (end: string) =>
    `<h1>Top</h1><div style="height:3000px"></div><p>${end}</p><div style="height:900px"></div>`
  const { status, report } = await compare({ "/": long("Old end") }, { "/": long("New end") })
  expect(status).toBe(0)
  expect(report).toContain("“Old end” → “New end”")
  expect(report).toContain("1-changes.webp")
})

test("R4 what cannot be compared is said in a sentence", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "hotpaint-plain-"))
  try {
    writeFileSync(join(cwd, "package.json"), "{}")
    const said = async (...args: string[]) => {
      const { status, output } = await review(cwd, args)
      expect(status).toBe(1)
      expect(output).not.toContain("    at ")
      return output
    }
    expect(await said()).toContain("not a Git repository")
    expect(await said("--before", "nowhere", "--after", "http://localhost:1")).toContain("nowhere")
    expect(await said("--pages", "pricing")).toContain("such as /pricing")
    expect(await said("--size", "huge")).toContain("1280x800")
    mkdirSync(join(cwd, "mine"))
    writeFileSync(join(cwd, "mine/notes.txt"), "keep")
    const urls = ["--before", "http://localhost:1", "--after", "http://localhost:1"]
    expect(await said(...urls, "--out", "mine")).toContain("has other files in it")
    expect(readdirSync(join(cwd, "mine"))).toEqual(["notes.txt"])
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

/** A repository with the Vue app on `main`, and a branch on top of it. */
function repository(name: string): string {
  const dir = join(WORK, name)
  rmSync(dir, { recursive: true, force: true })
  // The app is not at the top, as in a workspace.
  const app = join(dir, "apps/shop")
  cpSync(join(REPO, "playground/vite-vue"), app, {
    recursive: true,
    filter: (path) => !path.includes("node_modules"),
  })
  writeFileSync(join(dir, ".gitignore"), "node_modules\n.env.local\n")
  mustRun(app, "npm", ["install", "--no-audit", "--no-fund"])
  edit(app, "Open until three", "{{ hours }}")
  edit(app, "const count", "const hours = import.meta.env.VITE_HOURS\nconst count")
  writeFileSync(join(app, ".env.local"), "VITE_HOURS=Open until four\n")
  git(dir, "init", "-q", "-b", "main")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "base")
  git(dir, "checkout", "-qb", "feature")
  return app
}
const git = (cwd: string, ...args: string[]) =>
  mustRun(cwd, "git", [
    ...["user.name=Test", "user.email=test@example.invalid", "commit.gpgsign=false"].flatMap(
      (setting) => ["-c", setting],
    ),
    ...args,
  ])
const edit = (app: string, from: string, to: string) => {
  const path = join(app, "src/App.vue")
  const text = readFileSync(path, "utf8")
  if (!text.includes(from)) throw new Error(`Not in the app: ${from}`)
  writeFileSync(path, text.replace(from, to))
}

test("R5 a branch is compared with where it left main, and nothing stays behind", async () => {
  const app = repository("review repository")
  const temp = mkdtempSync(join(WORK, "temp "))
  const env = { TMPDIR: temp }
  // Node keeps a cache of its own there.
  const leftovers = () => readdirSync(temp).filter((name) => name.startsWith("hotpaint-"))
  expect((await review(app, [], env)).output).toContain("Nothing differs from main.")

  edit(app, "Lunch is ready", "Dinner is ready")
  git(app, "commit", "-qam", "dinner")
  // Not committed yet, and part of the new version all the same.
  edit(app, "Fresh bread", "Warm bread")
  const { status, output } = await review(app, [], env)
  expect(output).toContain("/  2 changes")
  expect(status).toBe(0)
  const report = readFileSync(join(app, "hotpaint-review/index.html"), "utf8")
  expect(report).toContain("“Lunch is ready” → “Dinner is ready”")
  expect(report).toContain("“Fresh bread” → “Warm bread”")
  // Both versions had the settings that are not in Git.
  expect(report).not.toContain("Open until")

  expect(git(app, "status", "--porcelain").trim()).toBe("M apps/shop/src/App.vue")
  expect(git(app, "worktree", "list").trim().split("\n")).toHaveLength(1)
  expect(leftovers()).toEqual([])

  // Stopped halfway, it takes back what it has started.
  const running = start(app, [], env)
  await expect.poll(running.output, { timeout: 60_000 }).toContain("Starting the new version")
  running.child.kill("SIGINT")
  const stopped = await running.done
  expect(stopped.output).toContain("Stopped.")
  expect(stopped.status).toBe(1)
  expect(git(app, "worktree", "list").trim().split("\n")).toHaveLength(1)
  expect(leftovers()).toEqual([])
})
