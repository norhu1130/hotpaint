import { randomUUID } from "node:crypto"
import { type App, expect, test } from "./app"

const PAGE = "app/live/page.tsx"
const show = (app: App) => app.page.getByRole("button", { name: /^Show \d+ missed/ })
const all = (app: App) => app.page.getByRole("button", { name: "Play all" })
const again = (app: App) => app.page.getByRole("button", { name: /^Replay \d+ edit/ })

const write = (app: App, ...replacements: [string, string][]) => writeTo(app, PAGE, ...replacements)
async function writeTo(app: App, file: string, ...replacements: [string, string][]) {
  const call = { id: randomUUID(), file, tool: "Write" as const }
  await app.hook({ ...call, phase: "PreToolUse" })
  app.write(file, ...replacements)
  await app.hook({ ...call, phase: "PostToolUse" })
}
const see = (app: App, state: "hidden" | "visible") =>
  app.page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { get: () => state, configurable: true })
    document.dispatchEvent(new Event("visibilitychange"))
  }, state)
/** Wait until nothing is drawn, and return the frames since `from`. */
async function rest(app: App, from: number) {
  await app.page.waitForFunction((from) => {
    const { samples } = window as unknown as {
      samples: { t: number; tag: string | null; outline: object | null }[]
    }
    const since = samples.slice(from)
    const last = since.findLastIndex((s) => s.tag || s.outline)
    return last >= 0 && since.at(-1)!.t - since[last]!.t > 300
  }, from)
  return (await app.samples()).slice(from)
}

test("E56 an edit behind a hidden tab can be played after the return", async ({ app }) => {
  await app.open("/live")
  await expect(show(app)).toBeHidden()
  await see(app, "hidden")
  await write(app, ["A line below everything", "Words from behind the tab"])
  await expect(app.page.locator("#below")).toHaveText("Words from behind the tab")
  await app.page.waitForTimeout(500)
  await see(app, "visible")
  await expect(show(app)).toHaveText("Show 1 missed edit")
  await rest(app, 0)

  const from = (await app.samples()).length
  await show(app).click()
  await expect(show(app)).toBeHidden()
  const samples = await rest(app, from)
  // The old words come back, are selected and typed over.
  expect(samples.some((s) => s.marked === "A line below everything")).toBe(true)
  expect(samples.some((s) => s.pointer)).toBe(true)
  expect(await app.page.evaluate(() => document.getAnimations().length)).toBe(0)
})

test("E57 edits on a page that nobody touches are offered again", async ({ app }) => {
  // The clock of the page is put forward, as if two minutes went by.
  await app.page.addInitScript(() => {
    const now = performance.now.bind(performance)
    let ahead = 0
    performance.now = () => now() + ahead
    Object.assign(window, { wait: (ms: number) => (ahead += ms) })
  })
  await app.open("/live")
  await write(app, ["Sized box", "Seen box"])
  await rest(app, 0)
  await expect(show(app)).toBeHidden()

  await app.page.evaluate(() => (window as unknown as { wait(ms: number): void }).wait(130_000))
  let from = (await app.samples()).length
  await write(app, ["A line below everything", "First draft"])
  await rest(app, from)
  await app.page.waitForTimeout(1200)
  from = (await app.samples()).length
  await write(app, ["First draft", "Final words"])
  await rest(app, from)
  await app.page.waitForTimeout(1200)
  from = (await app.samples()).length
  await write(app, ['background: "#eeeeee", padding: 12', 'background: "#fde68a", padding: 12'])
  await rest(app, from)
  // Whoever only watches is left alone.
  await expect(show(app)).toBeHidden()
  await expect(again(app)).toBeHidden()

  // Back again, in a window too low for the first of the two places.
  await app.page.setViewportSize({ width: 1280, height: 220 })
  await app.page.waitForTimeout(600)
  await expect(again(app)).toHaveText("Replay 2 edits")
  from = (await app.samples()).length
  await again(app).click()
  const samples = await rest(app, from)
  expect(samples.some((s) => s.marked === "A line below everything")).toBe(true)
  expect(samples.every((s) => s.marked !== "First draft")).toBe(true)
  await expect(app.page.locator("#below")).toBeInViewport()
  const outline = samples.findLast((s) => s.outline)!
  expect(Math.abs(outline.outline!.y + 3 - outline.live.below!.y)).toBeLessThan(2)

  await expect(again(app)).toHaveText("Replay 1 edit")
  await app.page.getByRole("button", { name: "Dismiss missed edits" }).click()
  await expect(again(app)).toBeHidden()
})

test("E58 a missed edit is played where its element stands by now", async ({ app }) => {
  await app.open("/live")
  await see(app, "hidden")
  await write(app, ["A line below everything", "Words from behind the tab"])
  await expect(app.page.locator("#below")).toHaveText("Words from behind the tab")
  await app.page.waitForTimeout(500)
  await see(app, "visible")
  await rest(app, 0)
  await app.page.waitForTimeout(1200)
  // A later edit, which is seen, pushes the place down.
  let from = (await app.samples()).length
  await write(app, ["{/* slot */}", '<p key="fresh">Brand new line</p>'])
  await rest(app, from)
  from = (await app.samples()).length
  await show(app).click()
  const samples = await rest(app, from)
  expect(samples.some((s) => s.marked === "A line below everything")).toBe(true)
  const outline = samples.findLast((s) => s.outline)!
  expect(Math.abs(outline.outline!.y + 3 - outline.live.below!.y)).toBeLessThan(2)
})

test("E60 an edit outside of the view is kept, and one in view is not", async ({ app }) => {
  await app.page.setViewportSize({ width: 1280, height: 220 })
  await app.open("/live")
  await write(app, ["Card title", "New title"])
  await rest(app, 0)
  await app.page.waitForTimeout(4000)
  await expect(show(app)).toBeHidden()

  const from = (await app.samples()).length
  await write(app, ["After the panel", "Far below the fold"])
  await expect(show(app)).toHaveText("Show 1 missed edit", { timeout: 8000 })
  await expect(app.page.locator("#after")).not.toBeInViewport()
  await show(app).click()
  const samples = await rest(app, from)
  await expect(app.page.locator("#after")).toBeInViewport()
  expect(samples.some((s) => s.marked === "After the panel")).toBe(true)
  await expect(show(app)).toBeHidden()
})

test("E61 an edit of another page is offered on the way there", async ({ app }) => {
  await app.open("/")
  await writeTo(app, "app/server/page.tsx", ["has no client component", "was edited from afar"])
  await app.page.waitForTimeout(4500)
  await expect(show(app)).toBeHidden()
  await app.page.getByRole("link", { name: "Server page" }).click()
  await expect(app.page.getByText("This page was edited from afar.")).toBeVisible()
  await expect(show(app)).toHaveText("Show 1 missed edit")
  await app.page.waitForTimeout(600)
  const from = (await app.samples()).length
  await show(app).click()
  const samples = await rest(app, from)
  const text = (await app.page.getByText("This page was edited from afar.").boundingBox())!
  const outline = samples.findLast((s) => s.outline)!
  expect(Math.abs(outline.outline!.y + 3 - text.y)).toBeLessThan(2)
  await expect(show(app)).toBeHidden()
})

test("E62 missed edits outlive a reload", async ({ app }) => {
  await app.open("/live")
  await see(app, "hidden")
  await write(app, ["A line below everything", "Words from behind the tab"])
  await expect(app.page.locator("#below")).toHaveText("Words from behind the tab")
  await app.page.waitForTimeout(500)
  await see(app, "visible")
  await expect(show(app)).toHaveText("Show 1 missed edit")
  await rest(app, 0)

  await app.page.reload()
  await expect(show(app)).toHaveText("Show 1 missed edit")
  await app.baseline()
  const from = (await app.samples()).length
  await show(app).click()
  const samples = await rest(app, from)
  expect(samples.some((s) => s.marked === "A line below everything")).toBe(true)
  await expect(show(app)).toBeHidden()
  await app.page.reload()
  await expect(app.chip).toHaveText("Hotpaint · Connected")
  await app.baseline()
  await expect(show(app)).toBeHidden()
})

test("E66 the offer to play them again stays until it is dismissed", async ({ app }) => {
  // The idle time before it is put forward.
  await app.page.addInitScript(() => {
    const now = performance.now.bind(performance)
    let ahead = 0
    performance.now = () => now() + ahead
    Object.assign(window, { wait: (ms: number) => (ahead += ms) })
  })
  await app.open("/live")
  const wait = (ms: number) =>
    app.page.evaluate((ms) => (window as unknown as { wait(ms: number): void }).wait(ms), ms)
  await wait(130_000)
  await write(app, ["Card title", "Seen or not"])
  await rest(app, 0)
  await expect(again(app)).toBeHidden()
  await app.page.mouse.move(300, 300)
  await expect(again(app)).toHaveText("Replay 1 edit")
  // One is played with the button that is there already.
  await expect(all(app)).toBeHidden()
  await wait(3_600_000)
  await app.page.mouse.move(400, 300)
  await app.page.waitForTimeout(300)
  await expect(again(app)).toHaveText("Replay 1 edit")
  await app.page.getByRole("button", { name: "Dismiss missed edits" }).click()
  await expect(again(app)).toBeHidden()
})

/** Three places are edited while the tab is hidden. */
async function missThree(app: App) {
  await app.open("/live")
  await see(app, "hidden")
  await write(app, ["Card title", "Title from behind"])
  await write(app, ["A line below everything", "Words from behind the tab"])
  await write(app, ["After the panel", "Panel from behind"])
  await expect(app.page.locator("#after")).toHaveText("Panel from behind")
  await app.page.waitForTimeout(500)
  await see(app, "visible")
  await expect(show(app)).toHaveText("Show 3 missed edits")
  await rest(app, 0)
}
const OLD = ["Card title", "A line below everything", "After the panel"]

test("E67 all missed edits can be played one after another", async ({ app }) => {
  await missThree(app)
  const from = (await app.samples()).length
  await all(app).click()
  await expect(app.page.getByRole("button", { name: "Stop", exact: true })).toBeVisible()
  // A live edit in the middle is shown as well and stops nothing.
  await expect(show(app)).toHaveText("Show 2 missed edits")
  await write(app, ["Sized box", "Live box"])
  await expect(show(app)).toBeHidden({ timeout: 20_000 })
  await expect(all(app)).toBeHidden()
  const samples = await rest(app, from)
  const marked = samples.map((s) => s.marked)
  for (const text of [...OLD, "Sized box"]) expect(marked, text).toContain(text)
  expect(await app.page.evaluate(() => document.getAnimations().length)).toBe(0)
})

test("E68 Escape and the button stop, and the rest is kept", async ({ app }) => {
  await missThree(app)
  const stopped = async (left: string) => {
    await expect(show(app)).toHaveText(left)
    await expect(app.page.getByRole("button", { name: "Stop", exact: true })).toBeHidden()
    const from = (await app.samples()).length
    await app.page.waitForTimeout(1500)
    const later = (await app.samples()).slice(from + 5)
    expect(later.every((s) => !s.outline && !s.tag)).toBe(true)
    await expect(show(app)).toHaveText(left)
  }
  await all(app).click()
  await expect(show(app)).toHaveText("Show 2 missed edits")
  // The focus is still on the button.
  await app.page.keyboard.press("Escape")
  await stopped("Show 2 missed edits")
  await all(app).click()
  await expect(show(app)).toHaveText("Show 1 missed edit")
  await app.page.getByRole("button", { name: "Stop", exact: true }).click()
  await stopped("Show 1 missed edit")
})

test("E69 an edit that lands while the user clicks is kept as missed", async ({ app }) => {
  await app.open("/live")
  const edit = write(app, ["A line below everything", "Edited during a click"])
  for (let i = 0; i < 12; i++) {
    await app.page.mouse.click(900, 600)
    await app.page.waitForTimeout(80)
  }
  await edit
  await expect(app.page.locator("#below")).toHaveText("Edited during a click")
  await expect(show(app)).toHaveText("Show 1 missed edit")
  await app.page.waitForTimeout(600)
  const from = (await app.samples()).length
  await show(app).click()
  expect((await rest(app, from)).some((s) => s.marked === "A line below everything")).toBe(true)
})

test("E70 a browser that a program controls shows the page as it is", async ({ app }) => {
  await app.page.addInitScript(() => localStorage.removeItem("hotpaint:motion"))
  await app.page.goto(`${app.server.url}/live`)
  await app.page.waitForTimeout(2500)
  await write(app, ["width: 200, height: 40", "width: 420, height: 40"])
  const sized = app.page.locator("#sized")
  await expect(sized).toHaveAttribute("style", /width: ?420px/)
  expect((await sized.boundingBox())!.width).toBe(420)
  await expect(app.page.locator("hotpaint-overlay")).toHaveCount(0)
})

test("E71 an edit of a translation file is shown like any other", async ({ app }) => {
  await app.open("/words")
  await app.edit("messages/en.json", "Words from a file", "New words in a file")
  const samples = await app.playback()
  expect(samples.some((s) => s.marked === "Words from a file")).toBe(true)
  expect(samples.some((s) => s.tag?.startsWith("Claude"))).toBe(true)
})
