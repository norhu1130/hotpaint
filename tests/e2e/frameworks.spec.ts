import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { expect } from "@playwright/test"
import { App } from "./app"
import { test } from "./base"
import { copyApp, mustRun, REPO, run, serve, TARBALL, WORK, type Server } from "./consumer"

/** Frameworks that render on a server, where Vite never sees the HTML of a page. */
const APPS = [
  {
    name: "sveltekit",
    title: "Vite 8.",
    config: "vite.config.ts",
    page: "src/routes/+page.svelte",
    build: ".svelte-kit/output",
    keeps: false,
  },
  {
    name: "react-router",
    title: "Vite 8.",
    config: "vite.config.ts",
    page: "app/routes/home.tsx",
    build: "build",
    keeps: true,
  },
  {
    name: "nuxt",
    title: "Nuxt 4.",
    config: "nuxt.config.ts",
    page: "app/app.vue",
    build: ".output",
    keeps: true,
  },
]

for (const { name, title, config, page: file, build, keeps } of APPS)
  test.describe(`A server that renders with ${name}`, () => {
    test.describe.configure({ mode: "serial" })

    let dir: string
    let server: Server
    let before: { config: string; package: string }
    const read = (path: string) => readFileSync(join(dir, path), "utf8")
    const hotpaint = (...args: string[]) => run(dir, "npm", ["exec", "--", "hotpaint", ...args])
    const start = () => {
      const port = String(4500 + test.info().workerIndex)
      return serve(dir, "npm", ["run", "dev", "--", "--port", port], /Local:/)
    }

    test.beforeAll(async () => {
      dir = join(WORK, `${name} ${test.info().workerIndex}`)
      copyApp(join(REPO, `playground/${name}`), dir)
      mustRun(dir, "npm", ["install", "--no-audit", "--no-fund"])
      before = { config: read(config), package: read("package.json") }
      const init = ["hotpaint", "init", "--from", TARBALL, "--agents", "claude"]
      mustRun(dir, "npm", ["exec", "--yes", "--package", TARBALL, "--", ...init])
      server = await start()
    })
    test.afterAll(async () => {
      await server?.stop()
      rmSync(dir, { recursive: true, force: true })
    })

    test("S1 the page is rendered on the server, and an edit is typed at its place", async ({
      page,
    }) => {
      const errors: string[] = []
      page.on("pageerror", (error) => errors.push(error.message))
      // The first page of Nuxt says that it is still starting.
      await expect
        .poll(async () => (await fetch(server.url)).text(), { timeout: 30_000 })
        .toContain("Lunch is ready</h1>")
      const app = new App(dir, server, page)
      await app.open()
      // The button of a page from the server does nothing until its scripts have started.
      const ordered = page.locator("output")
      await expect(async () => {
        if ((await ordered.textContent()) === "0")
          await page.getByRole("button", { name: "Order" }).click()
        await expect(ordered).toHaveText("1", { timeout: 500 })
      }).toPass()
      // The click must be long enough ago that the edit does not count as an effect of it.
      await page.waitForTimeout(1200)
      await app.edit(file, "Lunch is ready", "Dinner is served")
      const samples = await app.playback()
      expect(samples.some((s) => s.tag?.startsWith("Claude"))).toBe(true)
      expect(samples.some((s) => s.marked === "Lunch is ready")).toBe(true)
      await expect(page.locator("h1")).toHaveText("Dinner is served")
      await expect(page.locator("output")).toHaveText(keeps ? "1" : "0")
      expect(errors).toEqual([])
      app.restore()
    })

    test("S2 doctor, a production build and removal", async () => {
      const doctor = hotpaint("doctor")
      expect(doctor.output).toContain(`${config} loads Hotpaint`)
      expect(doctor.output).toContain(title)
      expect(doctor.status, doctor.output).toBe(0)
      await server.stop()
      // Nothing is left behind that would keep the next start from connecting.
      expect(hotpaint("doctor").output).toContain("Not running")

      mustRun(dir, "npm", ["run", "build"])
      for (const entry of readdirSync(join(dir, build), { recursive: true, withFileTypes: true }))
        if (entry.isFile())
          expect(readFileSync(join(entry.parentPath, entry.name), "utf8")).not.toMatch(
            /hotpaint-overlay/,
          )

      const removed = hotpaint("remove")
      expect(removed.status, removed.output).toBe(0)
      expect(read(config)).toBe(before.config)
      expect(JSON.parse(read("package.json"))).toEqual(JSON.parse(before.package))
      expect(existsSync(join(dir, ".claude"))).toBe(false)
    })
  })
