import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect } from "@playwright/test"
import { App } from "./app"
import { test } from "./base"
import { CLEAN, copyApp, hotpaintDev, mustRun, NEXT, TARBALL, WORK, type Server } from "./consumer"

const FILES = {
  "pages/_app.tsx": `import type { AppProps } from "next/app"
import "../styles/site.css"

export default function Site({ Component, pageProps }: AppProps) {
  return <Component {...pageProps} />
}
`,
  "pages/index.tsx": `import Link from "next/link"
import { useState } from "react"
import styles from "../styles/card.module.css"

export default function Home() {
  const [count, setCount] = useState(0)
  return (
    <main>
      <h1>Lunch is ready</h1>
      <button onClick={() => setCount(count + 1)}>Order</button>
      <output>{count}</output>
      <div id="card" className={styles.card}>
        <strong>Today</strong>
      </div>
      <Link href="/menu">Menu</Link>
    </main>
  )
}
`,
  "pages/menu.tsx": `export const getServerSideProps = () => ({ props: { dish: "Tomato soup" } })

export default function Menu({ dish }: { dish: string }) {
  return (
    <main>
      <h1>The menu</h1>
      <p id="dish">{dish}</p>
    </main>
  )
}
`,
  "styles/site.css": "main { max-width: 640px; margin: 60px auto; font-family: sans-serif }\n",
  "styles/card.module.css":
    ".card {\n  width: 240px;\n  padding: 12px;\n  background: #eeeeee;\n}\n",
}

const major = Number.parseInt(NEXT ?? "16", 10)
const BUNDLERS = [
  { name: "Turbopack", flags: major === 15 ? ["--turbopack"] : [] },
  { name: "webpack", flags: major === 15 ? [] : ["--webpack"] },
]

for (const { name, flags } of BUNDLERS)
  test.describe(`Pages Router with ${name}`, () => {
    test.describe.configure({ mode: "serial" })
    let dir: string
    let server: Server

    test.beforeAll(async () => {
      dir = join(WORK, `pages ${name} ${test.info().workerIndex}`)
      copyApp(CLEAN, dir)
      rmSync(join(dir, "app"), { recursive: true })
      for (const folder of ["pages", "styles"]) mkdirSync(join(dir, folder))
      for (const [file, text] of Object.entries(FILES)) writeFileSync(join(dir, file), text)
      const init = ["hotpaint", "init", "--from", TARBALL, "--agents", "claude"]
      mustRun(dir, "npm", ["exec", "--yes", "--package", TARBALL, "--", ...init])
      server = await hotpaintDev(dir, ["-p", "0", ...flags])
    })
    test.afterAll(async () => {
      await server?.stop()
      rmSync(dir, { recursive: true, force: true })
    })

    test("P1 text is typed at its place and the state stays", async ({ page }) => {
      const app = new App(dir, server, page)
      await app.open()
      await page.getByRole("button", { name: "Order" }).click()
      // The click must be long enough ago that the edit does not count as an effect of it.
      await page.waitForTimeout(1200)
      await app.edit("pages/index.tsx", "Lunch is ready", "Dinner is served")
      const samples = await app.playback()
      expect(samples.some((s) => s.tag?.startsWith("Claude"))).toBe(true)
      expect(samples.some((s) => s.marked === "Lunch is ready")).toBe(true)
      await expect(page.locator("output")).toHaveText("1")
      app.restore()
    })

    test("P2 a CSS module moves the element with the cue", async ({ page }) => {
      const app = new App(dir, server, page)
      await app.open()
      await app.edit("styles/card.module.css", "width: 240px", "width: 420px")
      const samples = await app.playback()
      expect(samples.some((s) => s.outline && s.tag?.startsWith("Claude"))).toBe(true)
      const widths = samples.flatMap((s) => (s.live.card ? [Math.round(s.live.card.width)] : []))
      expect(widths).toEqual([...widths].sort((a, b) => a - b))
      expect(new Set(widths).size).toBeGreaterThan(4)
      app.restore()
    })

    test("P3 data of the server is shown after a change of page", async ({ page }) => {
      const app = new App(dir, server, page)
      await app.open()
      await page.getByRole("link", { name: "Menu" }).click()
      await expect(page.locator("#dish")).toHaveText("Tomato soup")
      // The new page has to be measured, and its arrival must be over.
      await page.waitForTimeout(2000)
      await app.edit("pages/menu.tsx", "Tomato soup", "Onion soup")
      const samples = await app.playback()
      expect(samples.some((s) => s.marked === "Tomato soup")).toBe(true)
      app.restore()
    })
  })
