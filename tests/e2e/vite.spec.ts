import { expect } from "@playwright/test"
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { App } from "./app"
import { test } from "./base"
import { copyApp, mustRun, REPO, run, serve, TARBALL, WORK, type Server } from "./consumer"

test.describe.configure({ mode: "serial" })

const APP = "src/App.tsx"
/** Another major version to test with, such as 6. The playground has the current one. */
const MAJOR = process.env.HOTPAINT_VITE ?? "8"
const PLUGIN: Record<string, string> = { 6: "4", 7: "5" }
let dir: string
let server: Server
let before: Record<string, string>
const read = (file: string) => readFileSync(join(dir, file), "utf8")
const hotpaint = (...args: string[]) => run(dir, "npm", ["exec", "--", "hotpaint", ...args])
const start = () => serve(dir, "npm", ["run", "dev", "--", "--port", "0"])

test.beforeAll(async () => {
  dir = join(WORK, `vite ${test.info().workerIndex}`)
  copyApp(join(REPO, "playground/vite-react"), dir)
  const other = PLUGIN[MAJOR] ? [`vite@${MAJOR}`, `@vitejs/plugin-react@${PLUGIN[MAJOR]}`] : []
  mustRun(dir, "npm", ["install", "--no-audit", "--no-fund", "-D", ...other])
  before = { config: read("vite.config.ts"), package: read("package.json") }
  const init = ["hotpaint", "init", "--from", TARBALL, "--agents", "claude"]
  mustRun(dir, "npm", ["exec", "--yes", "--package", TARBALL, "--", ...init])
  server = await start()
})
test.afterAll(async () => {
  await server?.stop()
  rmSync(dir, { recursive: true, force: true })
})

test("V1 an edit of text is typed at its place and the state stays", async ({ page }) => {
  const app = new App(dir, server, page)
  await app.open()
  await page.getByRole("button", { name: "Order" }).click()
  await page.waitForTimeout(1200)
  await app.edit(APP, "Lunch is ready", "Dinner is served")
  const samples = await app.playback()
  expect(samples.some((s) => s.tag?.startsWith("Claude"))).toBe(true)
  expect(samples.some((s) => s.marked === "Lunch is ready")).toBe(true)
  await expect(page.locator("h1")).toHaveText("Dinner is served")
  await expect(page.locator("output")).toHaveText("1")
  app.restore()
})

test("V2 a stylesheet, a size and a new item are shown", async ({ page }) => {
  const app = new App(dir, server, page)
  await app.open()
  await app.edit("src/style.css", "background: #eeeeee", "background: #fde68a")
  const color = await app.playback()
  expect(color.some((s) => s.outline && s.tag?.startsWith("Claude"))).toBe(true)
  await expect(page.locator("#card")).toHaveCSS("background-color", "rgb(253, 230, 138)")

  let from = (await app.samples()).length
  await app.edit("src/style.css", "width: 240px", "width: 420px")
  await expect
    .poll(async () => (await page.locator("#card").boundingBox())!.width)
    .toBeGreaterThan(400)
  await page.waitForTimeout(1500)
  const sized = (await app.samples()).slice(from)
  expect(sized.some((s) => s.outline && s.tag?.startsWith("Claude"))).toBe(true)
  // The new size never shows before the cue moves there.
  const widths = sized.map((s) => Math.round(s.live.card!.width))
  expect(widths).toEqual([...widths].sort((a, b) => a - b))
  expect(new Set(widths).size).toBeGreaterThan(4)

  from = (await app.samples()).length
  await app.edit(APP, '"Fresh bread"]', '"Fresh bread", "Apple pie"]')
  await expect(page.locator("li")).toHaveCount(3)
  await page.waitForTimeout(2000)
  const added = (await app.samples()).slice(from)
  expect(added.some((s) => s.outline && s.tag?.startsWith("Claude"))).toBe(true)
  app.restore()
})

test("V3 a new config restarts Vite and the bridge goes on", async ({ page }) => {
  const app = new App(dir, server, page)
  await app.open()
  const config = read("vite.config.ts")
  writeFileSync(
    join(dir, "vite.config.ts"),
    config.replace("plugins:", 'base: "/shop/",\n  plugins:'),
  )
  await expect.poll(() => server.output()).toContain("server restarted")
  await page.goto(`${new URL(server.url).origin}/shop/`)
  await expect(app.chip).toHaveText("Hotpaint · Connected")
  await app.baseline()
  await app.edit(APP, "Open until three", "Open until four")
  expect((await app.playback()).some((s) => s.marked === "Open until three")).toBe(true)
  app.restore()
  writeFileSync(join(dir, "vite.config.ts"), config)
  await expect.poll(() => server.output().split("server restarted").length).toBeGreaterThan(2)
})

test("V4 doctor, a production build and removal", async () => {
  const doctor = hotpaint("doctor")
  expect(doctor.output).toContain("vite.config.ts loads Hotpaint")
  expect(doctor.output).toContain(`Vite ${MAJOR}.`)
  expect(doctor.status, doctor.output).toBe(0)
  expect(hotpaint("remove").output).toContain("The dev server is running")

  mustRun(dir, "npm", ["run", "build"])
  for (const file of readdirSync(join(dir, "dist"), { recursive: true, withFileTypes: true }))
    if (file.isFile())
      expect(readFileSync(join(file.parentPath, file.name), "utf8")).not.toMatch(/hotpaint-overlay/)

  await server.stop()
  const removed = hotpaint("remove")
  expect(removed.status, removed.output).toBe(0)
  expect(read("vite.config.ts")).toBe(before.config)
  expect(JSON.parse(read("package.json"))).toEqual(JSON.parse(before.package!))
  expect(existsSync(join(dir, ".claude"))).toBe(false)
  server = await start()
  expect((await (await fetch(server.url)).text()).includes("hotpaint")).toBe(false)
})
