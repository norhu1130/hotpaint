import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect } from "@playwright/test"
import { App } from "./app"
import { test } from "./base"
import { copyApp, mustRun, REPO, run, serve, TARBALL, WORK, type Server } from "./consumer"

/** Another major version to test with, such as 6. The playground has the current one. */
const MAJOR = process.env.HOTPAINT_VITE ?? "8"
/** The plugins that go with an earlier version of Vite. */
const PLUGINS: Record<string, Record<string, string>> = {
  6: { react: "plugin-react@4", vue: "plugin-vue@6", svelte: "vite-plugin-svelte@5" },
  7: { react: "plugin-react@5", vue: "plugin-vue@6", svelte: "vite-plugin-svelte@6" },
}

/** `keeps`: an edit of the component leaves its state alone. Svelte and Solid make it anew. */
const APPS = [
  { name: "react", APP: "src/App.tsx", css: "src/style.css", keeps: true },
  { name: "vue", APP: "src/App.vue", css: "src/App.vue", keeps: true },
  { name: "svelte", APP: "src/App.svelte", css: "src/App.svelte", keeps: false },
  { name: "solid", APP: "src/App.tsx", css: "src/style.css", keeps: false },
  { name: "preact", APP: "src/App.tsx", css: "src/style.css", keeps: true },
]

for (const { name, APP, css, keeps } of APPS)
  test.describe(`Vite with ${name}`, () => {
    test.describe.configure({ mode: "serial" })

    let dir: string
    let server: Server
    let before: Record<string, string>
    const read = (file: string) => readFileSync(join(dir, file), "utf8")
    const hotpaint = (...args: string[]) => run(dir, "npm", ["exec", "--", "hotpaint", ...args])
    const start = (...args: string[]) =>
      serve(dir, "npm", ["run", "dev", "--", "--port", "0", ...args])

    test.beforeAll(async () => {
      dir = join(WORK, `vite ${name} ${test.info().workerIndex}`)
      copyApp(join(REPO, `playground/vite-${name}`), dir)
      const plugin = PLUGINS[MAJOR]?.[name]
      const scope = name === "svelte" ? "@sveltejs" : "@vitejs"
      const other = MAJOR === "8" ? [] : [`vite@${MAJOR}`]
      if (plugin) other.push(`${scope}/${plugin}`)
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
      // The click must be long enough ago that the edit does not count as an effect of it.
      await page.waitForTimeout(1200)
      await app.edit(APP, "Lunch is ready", "Dinner is served")
      const samples = await app.playback()
      expect(samples.some((s) => s.tag?.startsWith("Claude"))).toBe(true)
      expect(samples.some((s) => s.marked === "Lunch is ready")).toBe(true)
      await expect(page.locator("h1")).toHaveText("Dinner is served")
      await expect(page.locator("output")).toHaveText(keeps ? "1" : "0")
      app.restore()
    })

    test("V2 a stylesheet, a size and a new item are shown", async ({ page }) => {
      const app = new App(dir, server, page)
      await app.open()
      await app.edit(css, "background: #eeeeee", "background: #fde68a")
      const color = await app.playback()
      expect(color.some((s) => s.outline && s.tag?.startsWith("Claude"))).toBe(true)
      await expect(page.locator("#card")).toHaveCSS("background-color", "rgb(253, 230, 138)")

      let from = (await app.samples()).length
      await app.edit(css, "width: 240px", "width: 420px")
      await expect
        // Svelte makes the component anew, and for a moment there is no card.
        .poll(async () => (await page.locator("#card").boundingBox())?.width ?? 0)
        .toBeGreaterThan(400)
      // Until the cue is over.
      await page.waitForTimeout(1500)
      const sized = (await app.samples()).slice(from)
      expect(sized.some((s) => s.outline && s.tag?.startsWith("Claude"))).toBe(true)
      // The new size never shows before the cue moves there.
      const widths = sized.map((s) => Math.round(s.live.card!.width))
      expect(widths).toEqual([...widths].sort((a, b) => a - b))
      expect(new Set(widths).size).toBeGreaterThan(2)

      from = (await app.samples()).length
      await app.edit(APP, '"Fresh bread"]', '"Fresh bread", "Apple pie"]')
      await expect(page.locator("li")).toHaveCount(3)
      // Until the cue is over.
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
      // An edit before Vite itself is connected never reaches the page. Safari takes seconds.
      const linked = page.waitForEvent("console", (line) => line.text() === "[vite] connected.")
      // The new server listens a moment after that.
      await expect(async () => {
        await page.goto(`${new URL(server.url).origin}/shop/`)
      }).toPass()
      await linked
      await expect(app.chip).toHaveText("Hotpaint · Connected")
      await app.baseline()
      await app.edit(APP, "Open until three", "Open until four")
      expect((await app.playback()).some((s) => s.marked === "Open until three")).toBe(true)
      app.restore()
      writeFileSync(join(dir, "vite.config.ts"), config)
      await expect.poll(() => server.output().split("server restarted").length).toBeGreaterThan(2)
    })

    test("V5 the config can be in another folder than the app", async ({ page }) => {
      await server.stop()
      const config = read("vite.config.ts")
      rmSync(join(dir, "vite.config.ts"))
      mkdirSync(join(dir, "config"))
      writeFileSync(join(dir, "config/vite.config.ts"), config)
      server = await start("--config", "config/vite.config.ts")
      const app = new App(dir, server, page)
      await app.open()
      await app.edit(APP, "Open until three", "Open until four")
      expect((await app.playback()).some((s) => s.marked === "Open until three")).toBe(true)
      app.restore()
      await server.stop()
      rmSync(join(dir, "config"), { recursive: true })
      writeFileSync(join(dir, "vite.config.ts"), config)
      server = await start()
    })

    // Last, because Hotpaint is gone from the app afterwards.
    test("V4 doctor, a production build and removal", async () => {
      const doctor = hotpaint("doctor")
      expect(doctor.output).toContain("vite.config.ts loads Hotpaint")
      expect(doctor.output).toContain(`Vite ${MAJOR}.`)
      expect(doctor.status, doctor.output).toBe(0)
      expect(hotpaint("remove").output).toContain("The dev server is running")

      mustRun(dir, "npm", ["run", "build"])
      for (const file of readdirSync(join(dir, "dist"), { recursive: true, withFileTypes: true }))
        if (file.isFile())
          expect(readFileSync(join(file.parentPath, file.name), "utf8")).not.toMatch(
            /hotpaint-overlay/,
          )

      await server.stop()
      const removed = hotpaint("remove")
      expect(removed.status, removed.output).toBe(0)
      expect(read("vite.config.ts")).toBe(before.config)
      expect(JSON.parse(read("package.json"))).toEqual(JSON.parse(before.package!))
      expect(existsSync(join(dir, ".claude"))).toBe(false)
      server = await start()
      expect((await (await fetch(server.url)).text()).includes("hotpaint")).toBe(false)
    })
  })
