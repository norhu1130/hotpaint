import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { named, App, center, count, expect, test } from "./app"
import { turnOn } from "./base"
import { copyApp, hotpaintDev, run, serve, TEMPLATE, WORK, type Server } from "./consumer"

const HERO = "app/Hero.tsx"
const H1 = ["Build faster", "Build something amazing"] as const

test("E01 one host and no cue from hydration or repeated refresh", async ({ app }) => {
  await app.open()
  for (const mark of ["1", "2"]) {
    app.write(HERO, ['aria-label="Clicks"', `aria-label="Clicks" data-n="${mark}"`])
    await expect(app.page.locator("output")).toHaveAttribute("data-n", mark)
    app.restore()
    await expect(app.page.locator("output")).not.toHaveAttribute("data-n", mark)
  }
  await app.quiet(600)
  const samples = await app.samples()
  expect(count(samples, (s) => s.outline || s.pointer || s.tag)).toBe(0)
  await expect(app.page.locator("hotpaint-overlay")).toHaveCount(1)
})

test("E02 a correlated heading edit selects and reveals the confirmed text", async ({ app }) => {
  await app.open()
  const before = (await app.page.locator("h1").boundingBox())!
  await app.edit(HERO, ...H1)
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  expect(samples.some((s) => s.marked === H1[0])).toBe(true)
  const typed = samples.map((s) => s.proxyText).filter((text) => text && text !== H1[0])
  expect(typed.length).toBeGreaterThan(2)
  for (const text of typed) expect(H1[1].startsWith(text)).toBe(true)
  // Nothing is drawn before the page itself shows the new text.
  expect(samples.find(named)!.h1).toBe(H1[1])
  const outline = samples.findLast((s) => s.outline)!.outline!
  expect(Math.abs(outline.x - (before.x - 3))).toBeLessThan(1)
  await expect(app.page.locator("h1")).toHaveText(H1[1])
})

test("E03 the pointer carries the button between its measured positions", async ({ app }) => {
  await app.open()
  const button = app.page.locator("button", { hasText: "Get started" })
  const from = (await button.boundingBox())!
  await app.edit(HERO, "flex-start", "flex-end")
  const samples = await app.playback()
  const to = (await button.boundingBox())!
  expect(to.x - from.x).toBeGreaterThan(4)
  expect(count(samples, named)).toBe(1)
  const drag = samples.filter((s) => s.proxy)
  expect(Math.abs(drag[0]!.proxy!.x - from.x)).toBeLessThan(1.5)
  expect(Math.abs(drag.at(-1)!.proxy!.x - to.x)).toBeLessThan(1.5)
  // The pointer box starts 2 px before its tip.
  const tips = drag.filter((s) => s.outline).map((s) => s.pointer!.x + 2)
  expect(Math.abs(tips[0]! - center(from).x)).toBeLessThan(2)
  expect(Math.abs(tips.at(-1)! - center(to).x)).toBeLessThan(2)
  for (let i = 1; i < tips.length; i++) expect(tips[i]!).toBeGreaterThanOrEqual(tips[i - 1]! - 0.5)
})

test("E04 a background change plays one style cue and keeps the real value", async ({ app }) => {
  await app.open()
  await app.edit(HERO, "#171717", "#4F46E5")
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  const colors = samples.flatMap((s) => (s.proxyColor ? [s.proxyColor] : []))
  expect(colors[0]).toBe("rgb(23, 23, 23)")
  expect(new Set(colors).size).toBeGreaterThan(2)
  expect(new Set(samples.flatMap((s) => (s.proxy ? [Math.round(s.proxy.x)] : []))).size).toBe(1)
  await expect(app.page.locator("button", { hasText: "Get started" })).toHaveCSS(
    "background-color",
    "rgb(79, 70, 229)",
  )
})

test("E05 a larger heading is the focus and the button is not dragged", async ({ app }) => {
  await app.open()
  await app.edit(HERO, "fontSize: 40", "fontSize: 56")
  const samples = await app.playback()
  const heading = (await app.page.locator("h1").boundingBox())!
  expect(count(samples, named)).toBe(1)
  expect(samples.every((s) => !s.proxy)).toBe(true)
  const glyphs = await app.page.locator("h1").evaluate((node) => {
    const range = document.createRange()
    range.selectNodeContents(node)
    return range.getBoundingClientRect().right
  })
  expect(samples.findLast((s) => s.pointer)!.pointer!.x).toBeLessThan(glyphs)
  for (const { outline } of samples)
    if (outline) expect(Math.abs(outline.y - (heading.y - 3))).toBeLessThan(1)
})

test("E06 Korean and emoji are revealed by whole graphemes", async ({ app }) => {
  await app.open()
  const text = "더 빠르게 만들기 👩🏽‍💻"
  await app.edit(HERO, "Build faster", text)
  const samples = await app.playback()
  const parts = Array.from(
    new Intl.Segmenter("ko", { granularity: "grapheme" }).segment(text),
    (s) => s.segment,
  )
  const prefixes = new Set(parts.map((_, i) => parts.slice(0, i + 1).join("")))
  const typed = samples.map((s) => s.proxyText).filter((value) => value && value !== "Build faster")
  expect(typed).toContain(text)
  for (const value of typed) expect(prefixes.has(value), value).toBe(true)
})

test("E07 three changes in one save finish within the queue budget", async ({ app }) => {
  await app.open()
  await app.rewrite(HERO, [...H1], ["flex-start", "flex-end"], ["#171717", "#4F46E5"])
  const samples = await app.playback()
  const cues = samples.filter((s) => s.outline || s.pointer)
  const length = cues.at(-1)!.t - cues[0]!.t
  expect(length).toBeLessThan(2400)
  expect(samples.some((s) => s.proxy)).toBe(true)
  expect(samples.some((s) => s.marked === H1[0])).toBe(true)
  await expect(app.page.locator("h1")).toHaveText(H1[1])
  await expect(app.page.locator("button", { hasText: "Get started" })).toHaveCSS(
    "background-color",
    "rgb(79, 70, 229)",
  )
})

test("E08 the last of three quick edits wins", async ({ app }) => {
  await app.open()
  await app.edit(HERO, "Build faster", "Build one")
  await app.edit(HERO, "Build one", "Build two")
  await app.edit(HERO, "Build two", "Build three")
  await expect(app.page.locator("h1")).toHaveText("Build three")
  const samples = await app.playback()
  expect(
    samples
      .map((s) => s.proxyText)
      .filter(Boolean)
      .at(-1),
  ).toBe("Build three")
  expect(samples.at(-1)).toMatchObject({ outline: null, pointer: null, tag: null, proxies: 0 })
})

test("E09 remounted look-alike buttons never get a pointer", async ({ app }) => {
  await app.open("/twins")
  const call = { id: randomUUID(), file: "app/twins/Twins.tsx", tool: "Write" as const }
  await app.page
    .locator("button", { hasText: "Choose plan" })
    .first()
    .evaluate((node) => Object.assign(window, { old: node }))
  await app.hook({ ...call, phase: "PreToolUse" })
  app.write(call.file, ['GENERATION = "a"', 'GENERATION = "b"'], ["flex-start", "flex-end"])
  await app.hook({ ...call, phase: "PostToolUse" })
  await app.page.waitForFunction(() => !window.old.isConnected)
  const samples = await app.quiet(1500)
  expect(samples.every((s) => !s.pointer && !s.tag)).toBe(true)
})

test("E10 a CSS module change without a DOM mutation is found", async ({ app }) => {
  await app.open("/styles")
  await app.edit("app/styles/card.module.css", "#171717", "#b91c1c")
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  const title = (await app.page.locator("h2").boundingBox())!
  expect(Math.abs(samples.find((s) => s.outline)!.outline!.y - (title.y - 3))).toBeLessThan(1)
  // A stylesheet arrives without a change of the document. The cue is there all the same
  // in the frame that shows the new color.
  const colored = samples.find((s) => s.h2Color === "rgb(185, 28, 28)")!
  expect(colored.tag).not.toBeNull()
  await expect(app.page.locator("h2")).toHaveCSS("color", "rgb(185, 28, 28)")
})

test("E11 a Tailwind alignment change is a measured move", async ({ app }) => {
  await app.open("/styles")
  const button = app.page.locator("button", { hasText: "Tailwind action" })
  const from = (await button.boundingBox())!
  await app.edit("app/styles/page.tsx", "justify-start", "justify-end")
  const samples = await app.playback()
  const to = (await button.boundingBox())!
  expect(to.x - from.x).toBeGreaterThan(100)
  const drag = samples.filter((s) => s.outline && s.pointer)
  expect(Math.abs(drag[0]!.outline!.x + 3 - from.x)).toBeLessThan(1.5)
  expect(Math.abs(drag.at(-1)!.outline!.x + 3 - to.x)).toBeLessThan(1.5)
})

test("E12 page activity and user input are never attributed to Claude", async ({ app }) => {
  await app.open("/noise")
  const { page } = app
  // An operation is pending the whole time, which is when a wrong label would be possible.
  const call = { id: randomUUID(), file: "app/noise/page.tsx", tool: "Write" as const }
  await app.hook({ ...call, phase: "PreToolUse" })
  await app.hook({ ...call, phase: "PostToolUse" })
  await page.getByLabel("Name").pressSequentially("Ada", { delay: 60 })
  await page.mouse.wheel(0, 300)
  // Until the effects of the input are over, so that the resize is judged by itself.
  await page.waitForTimeout(700)
  await page.setViewportSize({ width: 900, height: 700 })
  // Longer than any wrong cue would take to begin.
  await page.waitForTimeout(1500)
  expect(count(await app.samples(), (s) => s.tag || s.pointer)).toBe(0)
  await expect(page.locator("#greeting")).toHaveText("Hello Ada")
})

test("E13 duplicated and reordered events play once", async ({ app }) => {
  await app.open()
  const call = { id: randomUUID(), file: HERO, old: H1[0] }
  app.write(HERO, [...H1])
  await app.hook({ ...call, phase: "PostToolUse" })
  await app.hook({ ...call, phase: "PreToolUse" })
  await Promise.all([1, 2].map(() => app.hook({ ...call, phase: "PostToolUse" })))
  await app.hook({ ...call, phase: "PreToolUse" })
  await app.playback()
  await app.quiet(1500)
  expect(count(await app.samples(), named)).toBe(1)
})

test("E14 a tool that fails or never ends does not own a later edit by hand", async ({ app }) => {
  await app.open()
  // A failed edit, and one that was denied and never reported back.
  const failing = { id: randomUUID(), file: HERO, old: H1[0] }
  await app.hook({ ...failing, phase: "PreToolUse" })
  await app.hook({ ...failing, phase: "PostToolUseFailure" })
  await app.hook({ id: randomUUID(), file: HERO, old: H1[0], phase: "PreToolUse" })
  await app.send("PreToolUse", randomUUID(), "Bash", { command: "npm run build" })
  expect(count(await app.quiet(800), (s) => s.outline || s.tag || s.pointer)).toBe(0)
  // Claude ends its turn. What the developer saves afterwards is the developer's.
  await app.send("Stop")
  // The end of the turn has to reach the bridge before the file changes.
  await app.page.waitForTimeout(600)
  app.write(HERO, [...H1])
  await expect(app.page.locator("h1")).toHaveText(H1[1])
  await app.quiet(1500)
  expect(count(await app.samples(), (s) => s.outline || s.tag || s.pointer)).toBe(0)
  expect((await app.trail()).join("\n")).toContain("your own edit")
})

test("E15 the button keeps its state and stays clickable during motion", async ({
  app,
  browserName,
}) => {
  await app.open()
  const { page } = app
  const button = page.locator("button", { hasText: "Get started" })
  await button.click()
  await expect(page.locator("output")).toHaveText("1")
  // The click must be long enough ago that the edit does not count as an effect of it.
  await page.waitForTimeout(1700)
  await app.edit(HERO, ...H1)
  await app.playback()
  await button.click()
  await expect(page.locator("output")).toHaveText("2")
  // The click must be long enough ago that the edit does not count as an effect of it.
  await page.waitForTimeout(1700)
  const seen = (await app.samples()).length
  await app.edit(HERO, "flex-start", "flex-end")
  await page.waitForFunction((from) => window.samples.slice(from).some((s) => s.proxy), seen)
  await button.click()
  await expect(page.locator("output")).toHaveText("3")
  await expect
    .poll(async () => (await app.samples()).at(-1)!)
    .toMatchObject({ proxies: 0, pointer: null, outline: null })
  // Safari never focuses a clicked button. Everywhere else the click must keep its focus.
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
    browserName === "webkit" ? "BODY" : "BUTTON",
  )
})

test("E16 navigation, reload and return rebuild the baseline", async ({ app }) => {
  await app.open()
  const { page } = app
  await page.evaluate(() => Object.assign(window, { same: true }))
  await page.getByRole("link", { name: "Server page" }).click()
  await expect(page.locator("h1")).toHaveText("Rendered on the server")
  await app.quiet(1200)
  await page.goBack()
  await expect(page.locator("h1")).toHaveText("Build faster")
  await app.quiet(1200)
  expect(await page.evaluate(() => window.same)).toBe(true)
  expect(count(await app.samples(), (s) => s.outline || s.tag)).toBe(0)
  await page.reload()
  await expect(app.chip).toHaveText("Hotpaint · Connected")
  await app.baseline()
  await expect(page.locator("hotpaint-overlay")).toHaveCount(1)
  await app.edit(HERO, ...H1)
  expect(count(await app.playback(), named)).toBe(1)
})

test("E17a pause by keyboard stops everything and survives a reload", async ({ app }) => {
  await app.open()
  await app.chip.focus()
  await app.page.keyboard.press("Enter")
  await expect(app.chip).toHaveText("Hotpaint · Paused")
  await expect(app.chip).toHaveAttribute("aria-pressed", "false")
  await app.edit(HERO, ...H1)
  await expect(app.page.locator("h1")).toHaveText(H1[1])
  await app.quiet(1200)
  expect(count(await app.samples(), (s) => s.outline || s.tag || s.pointer)).toBe(0)
  await app.page.reload()
  await expect(app.chip).toHaveText("Hotpaint · Paused")
  await app.chip.click()
  await expect(app.chip).toHaveText("Hotpaint · Connected")
  // The click must be long enough ago that the edit does not count as an effect of it.
  await app.page.waitForTimeout(1700)
  await app.edit(HERO, H1[1], "Build again")
  expect(count(await app.playback(), named)).toBe(1)
  // What was edited during the pause is not brought up afterwards either.
  expect((await app.trail()).some((line) => line.includes("made while paused"))).toBe(true)
})

test("E17b reduced motion shows a stationary outline", async ({ app }) => {
  await app.page.emulateMedia({ reducedMotion: "reduce" })
  await app.open()
  await app.edit(HERO, "flex-start", "flex-end")
  const samples = await app.playback()
  expect(samples.every((s) => !s.pointer && s.proxies === 0)).toBe(true)
  // The tentative outline may mark the old place first. The named one must not travel.
  expect(new Set(samples.filter((s) => s.tag && s.outline).map((s) => s.outline!.x)).size).toBe(1)
})

test("E17c Escape clears a running cue at once", async ({ app }) => {
  await app.open()
  // The cue can be over by the time the last hook has ended.
  const edit = app.edit(HERO, ...H1)
  await app.page.waitForFunction(() => window.samples.at(-1)!.marked)
  await app.page.keyboard.press("Escape")
  await edit
  // One or two frames, in which the overlay is emptied.
  await app.page.waitForTimeout(50)
  const samples = await app.quiet(800)
  expect(samples.every((s) => !s.outline && !s.pointer && !s.tag && s.proxies === 0)).toBe(true)
})

test("E18 a lost bridge and a bare next dev leave the page working", async ({ browser }) => {
  const dir = join(WORK, `bare ${test.info().workerIndex}`)
  copyApp(TEMPLATE, dir)
  const open = async (server: Server) => {
    const page = await browser.newPage()
    await turnOn(page)
    const app = new App(dir, server, page)
    await page.addInitScript(() => Object.assign(window, { samples: [] }))
    await page.goto(server.url)
    return app
  }
  const exercise = async (app: App, from: string, to: string) => {
    await app.page.locator("button", { hasText: "Get started" }).click()
    await expect(app.page.locator("output")).toHaveText("1")
    // Shortly after the click, where a change can be an effect of either.
    await app.page.waitForTimeout(800)
    await app.edit(HERO, from, to)
    await expect(app.page.locator("h1")).toHaveText(to)
    // A neutral outline may appear. A name must not.
    for (let i = 0; i < 10; i++) {
      await expect(app.page.locator("hotpaint-overlay .tag")).toBeHidden()
      await app.page.waitForTimeout(100)
    }
  }

  const wrapped = await hotpaintDev(dir)
  const first = await open(wrapped)
  await expect(first.chip).toHaveText("Hotpaint · Connected")
  const nextPid = Number(run(dir, "pgrep", ["-P", String(wrapped.child.pid)]).output.trim())
  // Only the wrapper dies, as in a crash. Next.js keeps serving without a bridge.
  wrapped.child.kill("SIGKILL")
  await expect(first.chip).not.toHaveText("Hotpaint · Connected")
  await exercise(first, H1[0], "Edited without a bridge")
  await first.page.close()
  process.kill(nextPid, "SIGTERM")
  await wrapped.exited

  const bare = await serve(dir, process.execPath, [
    "node_modules/next/dist/bin/next",
    "dev",
    "-p",
    "0",
  ])
  try {
    const second = await open(bare)
    await expect(second.chip).toHaveText("Hotpaint · DOM only")
    await exercise(second, "Edited without a bridge", "Edited under bare Next")
    await second.page.close()
  } finally {
    await bare.stop()
  }
})

test("E19 a server-rendered heading is observed", async ({ app }) => {
  await app.open("/server")
  await app.edit("app/server/page.tsx", "Rendered on the server", "Streamed from the server")
  await expect(app.page.locator("h1")).toHaveText("Streamed from the server")
  expect(count(await app.playback(), named)).toBe(1)
})

test("E20 a file without UI causes no cue", async ({ app }) => {
  await app.open()
  await app.edit("package.json", '"private": true', '"private":  true', { tool: "Write" })
  await app.quiet(1500)
  expect(count(await app.samples(), (s) => s.outline || s.tag || s.pointer)).toBe(0)
})

test("E21 an edit made with a shell command is shown as Claude's", async ({ app }) => {
  await app.open()
  await app.shell(`sed -i.bak 's/${H1[0]}/${H1[1]}/' app/Hero.tsx && rm app/Hero.tsx.bak`, HERO)
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  expect(samples.some((s) => s.marked === H1[0])).toBe(true)
  await expect(app.page.locator("h1")).toHaveText(H1[1])
})

test("E22 one command that changes the numbers in four rows plays all four at once", async ({
  app,
}) => {
  await app.open("/list")
  // Long enough to tell what runs on this page by itself.
  await app.page.waitForTimeout(3000)
  const file = "app/list/page.tsx"
  for (const [from, to] of [
    ["10", "6"],
    ["6", "10"],
  ]) {
    const seen = (await app.samples()).length
    await app.shell(`sed -i.bak 's/at ${from} pm/at ${to} pm/' ${file} && rm ${file}.bak`, file)
    await expect(app.page.locator("li p").first()).toHaveText(`Bread at ${to} pm`)
    await app.page.waitForFunction((seen) => {
      const { samples } = window
      const start = samples.findIndex((s, i) => i >= seen && s.tag)
      return start > 0 && samples.slice(start + 30).some((s) => !s.tag && s.proxies === 0)
    }, seen)
    const cue = (await app.samples()).slice(seen).filter((s) => s.pointers > 0)
    const rows = cue.filter((s) => s.marked)
    expect(rows.length).toBeGreaterThan(0)
    for (const { allMarked, pointers, tags } of rows) {
      expect(allMarked.sort()).toEqual(
        ["Bread", "Buns", "Rolls", "Rye"].map((name) => `${name} at ${from} pm`),
      )
      expect(pointers).toBe(4)
      expect(tags).toBe(1)
    }
    expect(cue.at(-1)!.t - cue[0]!.t).toBeLessThan(1600)
    // The old text is wider than the new box on the way to 6 pm.
    expect(rows.some((s) => s.clipped)).toBe(false)
    // A pause between two edits, as an agent makes one.
    await app.page.waitForTimeout(500)
  }
})

test("E23 Escape clears every pointer of one edit, and separate edits take turns", async ({
  app,
}) => {
  await app.open("/list")
  const file = "app/list/page.tsx"
  await app.shell(`sed -i.bak 's/at 10 pm/tomorrow/' ${file} && rm ${file}.bak`, file)
  await app.page.waitForFunction(() => window.samples.at(-1)!.pointers === 4)
  await app.page.keyboard.press("Escape")
  // One or two frames, in which the overlay is emptied.
  await app.page.waitForTimeout(50)
  const after = await app.quiet(800)
  expect(after.every((s) => s.pointers === 0 && !s.outline && s.proxies === 0)).toBe(true)

  // Until the place is measured again, which is after everything has come to rest.
  await app.page.waitForTimeout(1200)
  const seen = (await app.samples()).length
  await app.edit(file, "Bread tomorrow", "Bread at noon")
  // A dev server that is still busy would bring both edits to the page at once.
  await expect(app.page.locator("li p").first()).toHaveText("Bread at noon")
  // Recorded sessions leave about a second between two edits. Closer than the file watcher
  // can tell apart, they are one change.
  await app.page.waitForTimeout(600)
  await app.edit(file, "Buns tomorrow", "Buns at noon")
  await expect(app.page.locator("li p").last()).toHaveText("Buns at noon")
  await app.page.waitForFunction((seen) => {
    const { samples } = window
    const marked = new Set(
      samples
        .slice(seen)
        .map((s) => s.marked)
        .filter(Boolean),
    )
    return marked.size === 2 && samples.at(-1)!.pointers === 0
  }, seen)
  expect(Math.max(...(await app.samples()).slice(seen).map((s) => s.pointers))).toBe(1)
})

test("E36 a command that keeps running after its edit is still shown as Claude's", async ({
  app,
}) => {
  await app.open()
  // What an agent does: write the file, then format and type-check for seconds.
  await app.shell(
    `sed -i.bak 's/${H1[0]}/${H1[1]}/' app/Hero.tsx && rm app/Hero.tsx.bak && sleep 4`,
    HERO,
  )
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  await expect(app.page.locator("h1")).toHaveText(H1[1])
})

test("E37 an edit made while the tab was hidden is pointed out on return", async ({ app }) => {
  await app.open()
  // The terminal covers the browser while Claude works.
  await app.turn("hidden")
  await app.edit(HERO, H1[0], H1[1])
  await expect(app.page.locator("h1")).toHaveText(H1[1])
  const away = await app.quiet(1500)
  expect(count(away, (s) => s.outline || s.tag || s.pointer)).toBe(0)
  await app.turn("visible")
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  // It says where. The old text is not brought back to be typed over.
  expect(samples.every((s) => s.marked === null)).toBe(true)

  // Coming back to a page that nobody edited shows nothing.
  await app.turn("hidden")
  // Hidden for a moment, as when somebody looks at another tab.
  await app.page.waitForTimeout(300)
  await app.turn("visible")
  expect(count(await app.quiet(1200), (s) => s.outline || s.tag)).toBe(0)
})

const LIST = "app/list/page.tsx"
const RYE = /<li>\s*<h2>Rye<\/h2>\s*<p>Rye at 10 pm<\/p>\s*<\/li>/

test("E49 an item put into a list without keys is shown as the new item", async ({ app }) => {
  await app.open("/list")
  const rye = (await app.page.locator("h2", { hasText: "Rye" }).boundingBox())!
  const item = RYE.exec(app.read(LIST))![0]
  await app.rewrite(LIST, [item, `<li><h2>Wheat</h2><p>Wheat at 9 pm</p></li>${item}`])
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  // React rewrites every later item. None of them is typed: one item is new.
  expect(samples.every((s) => s.marked === null && s.proxies === 0)).toBe(true)
  expect(samples.some((s) => s.note === "added")).toBe(true)
  expect(Math.max(...samples.map((s) => s.pointers))).toBe(2)
  const outline = samples.findLast((s) => s.outline)!.outline!
  expect(Math.abs(outline.y - (rye.y - 3))).toBeLessThan(1)
  await expect(app.page.locator("li h2")).toHaveText(["Bread", "Wheat", "Rye", "Rolls", "Buns"])
})

test("E50 an item taken out of a list without keys is shown as the one that went", async ({
  app,
}) => {
  await app.open("/list")
  const rye = (await app.page.locator("h2", { hasText: "Rye" }).boundingBox())!
  await app.rewrite(LIST, [RYE.exec(app.read(LIST))![0], ""])
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  expect(samples.every((s) => s.marked === null && !s.pointer)).toBe(true)
  expect(samples.some((s) => s.note === "removed")).toBe(true)
  expect(samples.find(named)!.pieces.sort()).toEqual(["Rye", "Rye at 10 pm"])
  const outline = samples.find((s) => s.dashed)!.outline!
  expect(Math.abs(outline.y - (rye.y - 3))).toBeLessThan(1)
})

test("E115 a bar that is made anew by an edit is not shown as a part of it", async ({ app }) => {
  await app.open("/remade")
  const button = await app.page.locator("header button").elementHandle()
  const first = '{ title: "Bakery"'
  await app.edit(
    "app/remade/data.ts",
    first,
    `{ title: "Lighthouse", role: "Watcher of ships" },\n  ${first}`,
  )
  const samples = await app.playback()
  // Otherwise this says nothing: the button has to be another one.
  expect(await button!.evaluate((element) => element.isConnected)).toBe(false)
  await expect(app.page.locator("li h2")).toHaveText(["Lighthouse ↗", "Bakery ↗", "Harbour ↗"])
  const item = (await app.page.locator("li").first().boundingBox())!
  const outlines = samples.flatMap(({ outline }) => outline ?? [])
  expect(outlines.length).toBeGreaterThan(0)
  expect(Math.min(...outlines.map(({ y }) => y))).toBeGreaterThan(item.y - 10)
  expect(samples.every((s) => s.note !== "removed" && s.marked === null)).toBe(true)
  // The item is one thing, whatever it consists of.
  expect(Math.max(...samples.map((s) => s.pointers))).toBe(1)
  expect(count(samples, named)).toBe(1)
})

const REMADE = "app/remade/data.ts"

test("E116 a removed item is drawn whole, with the words next to an icon", async ({ app }) => {
  await app.open("/remade")
  const box = (await app.page.locator("li h2").first().boundingBox())!
  await app.edit(REMADE, '  { title: "Bakery", role: "Baker of bread" },\n', "")
  await app.page.waitForFunction(() => window.samples.some((s) => s.pieces.length > 0))
  const pieces = await app.page.evaluate(() => {
    const root = document.querySelector("hotpaint-overlay")!.shadowRoot!
    return [...root.querySelectorAll(".piece")]
      .filter((piece) => piece.textContent !== "")
      .map((piece) => {
        const range = document.createRange()
        range.selectNodeContents(piece)
        const lines = new Set([...range.getClientRects()].map(({ y }) => Math.round(y)))
        return { text: piece.textContent, lines: lines.size, x: range.getBoundingClientRect().x }
      })
  })
  expect(pieces.map(({ text }) => text).sort()).toEqual(["Baker of bread", "Bakery", "↗"])
  expect(pieces.every(({ lines }) => lines === 1)).toBe(true)
  expect(Math.abs(pieces.find(({ text }) => text === "Bakery")!.x - box.x)).toBeLessThan(1)
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
})

test("E117 text of two lines is typed only where it is different", async ({ app }) => {
  await app.open("/remade")
  const heading = app.page.locator("h1")
  const lines = () =>
    heading.evaluate((element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return [...range.getClientRects()].map(({ width }) => Math.round(width))
    })
  const old = await lines()
  expect(old.length).toBe(2)
  await app.page.evaluate(() => {
    window.probe = []
    const look = () => {
      const block = document.querySelector("hotpaint-overlay")!.shadowRoot!.querySelector(".block")
      if (block) {
        const widths = new Map<number, number>()
        const words = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
        while (words.nextNode()) {
          const range = document.createRange()
          range.selectNodeContents(words.currentNode)
          for (const { y, width } of range.getClientRects())
            widths.set(Math.round(y), (widths.get(Math.round(y)) ?? 0) + width)
        }
        const value = JSON.stringify([...widths.values()].map(Math.round))
        const cue = block.querySelector(".marked")?.textContent ?? ""
        window.probe.push({ t: performance.now(), cue, value })
      }
      requestAnimationFrame(look)
    }
    look()
  })
  await app.edit(
    REMADE,
    "never stops learning and growing.",
    "dreams of what could be, and bakes it.",
  )
  const samples = await app.playback()
  const probe = await app.page.evaluate(() => window.probe)
  // The old words stand in the lines in which they stood before.
  expect(JSON.parse(probe[0]!.value)).toEqual(old)
  expect(probe.some(({ cue }) => cue === "never stops learning and growing.")).toBe(true)
  expect(count(samples, named)).toBe(1)
  await expect(heading).toHaveText("A baker who dreams of what could be, and bakes it.")
})
