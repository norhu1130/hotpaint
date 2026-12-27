import { type App, expect, test } from "./app"

const PAGE = "app/live/page.tsx"
const show = (app: App) => app.page.getByRole("button", { name: /^Show \d+ missed/ })
const all = (app: App) => app.page.getByRole("button", { name: "Play all" })
const again = (app: App) => app.page.getByRole("button", { name: /^Replay \d+ edit/ })

const write = (app: App, ...replacements: [string, string][]) => app.rewrite(PAGE, ...replacements)

/** Puts the clock of the next page forward, as if nobody had touched it for that long. */
async function clockOf(app: App) {
  await app.page.addInitScript(() => {
    const now = performance.now.bind(performance)
    let ahead = 0
    performance.now = () => now() + ahead
    window.putForward = (ms) => void (ahead += ms)
  })
  return (ms: number) => app.page.evaluate((ms) => window.putForward(ms), ms)
}

/** Wait until nothing is drawn, and return the frames since `from`. */
async function rest(app: App, from: number) {
  await app.page.waitForFunction((from) => {
    const { samples } = window
    const since = samples.slice(from)
    const last = since.findLastIndex((s) => s.tag || s.outline)
    return last >= 0 && since.at(-1)!.t - since[last]!.t > 300
  }, from)
  return (await app.samples()).slice(from)
}

test("E56 an edit behind a hidden tab can be played after the return", async ({ app }) => {
  await app.open("/live")
  await expect(show(app)).toBeHidden()
  await app.turn("hidden")
  await write(app, ["A line below everything", "Words from behind the tab"])
  await expect(app.page.locator("#below")).toHaveText("Words from behind the tab")
  // Until the edit has been noted. No cue is drawn that could be waited for.
  await app.page.waitForTimeout(500)
  await app.turn("visible")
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
  const wait = await clockOf(app)
  await app.open("/live")
  await write(app, ["Sized box", "Seen box"])
  await rest(app, 0)
  await expect(show(app)).toBeHidden()

  await wait(130_000)
  let from = (await app.samples()).length
  await write(app, ["A line below everything", "First draft"])
  await rest(app, from)
  // Until the place is measured again, which is after everything has come to rest.
  await app.page.waitForTimeout(1200)
  from = (await app.samples()).length
  await write(app, ["First draft", "Final words"])
  await rest(app, from)
  // Until the place is measured again, which is after everything has come to rest.
  await app.page.waitForTimeout(1200)
  from = (await app.samples()).length
  await write(app, ['background: "#eeeeee", padding: 12', 'background: "#fde68a", padding: 12'])
  await rest(app, from)
  // Whoever only watches is left alone.
  await expect(show(app)).toBeHidden()
  await expect(again(app)).toBeHidden()

  // Back again, in a window too low for the first of the two places.
  await app.page.setViewportSize({ width: 1280, height: 220 })
  // Until the place is measured again, which is after everything has come to rest.
  await app.page.waitForTimeout(600)
  await expect(again(app)).toHaveText("Replay 2 edits")
  from = (await app.samples()).length
  await again(app).click()
  const samples = await rest(app, from)
  expect(samples.some((s) => s.marked === "A line below everything")).toBe(true)
  expect(samples.some((s) => s.marked === "First draft")).toBe(true)
  await expect(app.page.locator("#below")).toBeInViewport()
  const outline = samples.findLast((s) => s.outline)!
  expect(Math.abs(outline.outline!.y + 3 - outline.live.below!.y)).toBeLessThan(2)

  await expect(again(app)).toHaveText("Replay 1 edit")
  await app.page.getByRole("button", { name: "Dismiss missed edits" }).click()
  await expect(again(app)).toBeHidden()
})

test("E58 a missed edit is played where its element stands by now", async ({ app }) => {
  await app.open("/live")
  await app.turn("hidden")
  await write(app, ["A line below everything", "Words from behind the tab"])
  await expect(app.page.locator("#below")).toHaveText("Words from behind the tab")
  // Until the edit has been noted. No cue is drawn that could be waited for.
  await app.page.waitForTimeout(500)
  await app.turn("visible")
  await rest(app, 0)
  // Until the place is measured again, which is after everything has come to rest.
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
  // Longer than the offer would take to appear.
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
  await app.rewrite("app/server/page.tsx", ["has no client component", "was edited from afar"])
  // Longer than the page looks for a trace of the edit on it.
  await app.page.waitForTimeout(4500)
  await expect(show(app)).toBeHidden()
  await app.page.getByRole("link", { name: "Server page" }).click()
  await expect(app.page.getByText("This page was edited from afar.")).toBeVisible()
  await expect(show(app)).toHaveText("Show 1 missed edit")
  // The frames of the arrival must not count as those of the replay.
  await app.page.waitForTimeout(600)
  const from = (await app.samples()).length
  await show(app).click()
  const samples = await rest(app, from)
  const text = (await app.page.getByText("This page was edited from afar.").boundingBox())!
  const outline = samples.findLast((s) => s.outline)!
  expect(Math.abs(outline.outline!.y + 3 - text.y)).toBeLessThan(2)
  await expect(show(app)).toBeHidden()
})

/** Edits one after another behind a hidden tab, each of which reaches the page. */
async function rewriteBehind(app: App, from: string, steps: string[], read: () => Promise<string>) {
  await app.open("/live")
  await app.turn("hidden")
  let last = from
  for (const step of steps) {
    await write(app, [last, step])
    await expect.poll(read).toBe(step)
    last = step
  }
  // Until the edit has been noted. No cue is drawn that could be waited for.
  await app.page.waitForTimeout(500)
  await app.turn("visible")
  await expect(show(app)).toHaveText("Show 1 missed edit")
  await rest(app, 0)
  const start = (await app.samples()).length
  await show(app).click()
  return rest(app, start)
}

test("E86 the texts between the first and the last are typed as well", async ({ app }) => {
  const words = async () => (await app.page.locator("#below").textContent())!.trim()
  const steps = ["First draft", "A better second draft", "Final words"]
  const samples = await rewriteBehind(app, "A line below everything", steps, words)
  const marked = samples.flatMap((s) => s.marked ?? [])
  expect(marked.filter((text, i) => text !== marked[i - 1])).toEqual([
    "A line below everything",
    "First draft",
    "A better second draft",
  ])
  expect(await words()).toBe("Final words")
  expect(await app.page.evaluate(() => document.getAnimations().length)).toBe(0)
})

test("E87 the styles between the first and the last are shown as well", async ({ app }) => {
  const color = () =>
    app.page.locator("#card").evaluate((card) => {
      const [r, g, b] = getComputedStyle(card).backgroundColor.match(/\d+/g)!.map(Number)
      return `#${[r, g, b].map((part) => part!.toString(16).padStart(2, "0")).join("")}`
    })
  const samples = await rewriteBehind(app, "#eeeeee", ["#ff0000", "#0000ff"], color)
  const colors = samples.map((s) => s.cardColor)
  const [grey, red, blue] = ["rgb(238, 238, 238)", "rgb(255, 0, 0)", "rgb(0, 0, 255)"]
  // It stays on each of them for a while, and in this order.
  expect(colors.filter((value) => value === red).length).toBeGreaterThan(3)
  expect(colors.indexOf(grey)).toBeLessThan(colors.indexOf(red))
  expect(colors.lastIndexOf(red)).toBeLessThan(colors.lastIndexOf(blue))
  expect(samples.some((s) => s.note.startsWith("fill"))).toBe(true)
  expect(await app.page.evaluate(() => document.getAnimations().length)).toBe(0)
})

/** Opens the page with styles, and goes back home without loading anything anew. */
async function leaveStyles(app: App) {
  await app.open("/")
  await app.page.getByRole("link", { name: "Styles" }).click()
  await expect(app.page.locator("h2")).toBeVisible()
  await app.baseline()
  await app.page.goBack()
  await expect(app.page.locator("h1")).toBeVisible()
  await app.baseline()
}

/** Edits a page while another one is open, goes there and plays the one missed edit. */
async function styleElsewhere(app: App, seen: boolean, edit: () => Promise<void>) {
  if (seen) await leaveStyles(app)
  else await app.open("/")
  await edit()
  // Longer than the page looks for a trace of the edit on it.
  await app.page.waitForTimeout(4500)
  await expect(show(app)).toBeHidden()
  await app.page.getByRole("link", { name: "Styles" }).click()
  await expect(show(app)).toHaveText("Show 1 missed edit")
  // The frames of the arrival must not count as those of the replay.
  await app.page.waitForTimeout(600)
  const from = (await app.samples()).length
  await show(app).click()
  return rest(app, from)
}
const STYLES = "app/styles/page.tsx"

test("E88 a class edited on a page that was left is replayed there", async ({ app }) => {
  const samples = await styleElsewhere(app, true, () =>
    app.rewrite(STYLES, ["bg-neutral-900", "bg-blue-600"]),
  )
  expect(samples.some((s) => s.note.startsWith("fill"))).toBe(true)
  expect(samples.some((s) => s.tag?.startsWith("Claude"))).toBe(true)
})

test("E89 a stylesheet edited for a page that was left is replayed there", async ({ app }) => {
  const samples = await styleElsewhere(app, true, () =>
    app.rewrite("app/styles/card.module.css", ["#171717", "#dc2626"]),
  )
  expect(samples.some((s) => s.note.startsWith("text color"))).toBe(true)
  // The copy over the heading begins in the old color.
  expect(samples.some((s) => s.lineColor === "rgb(23, 23, 23)")).toBe(true)
})

test("E90 a class edited on a page that was never open is pointed out", async ({ app }) => {
  const samples = await styleElsewhere(app, false, () =>
    app.rewrite(STYLES, ["bg-neutral-900", "bg-blue-600"]),
  )
  const button = (await app.page.getByRole("button", { name: "Tailwind action" }).boundingBox())!
  const outline = samples.findLast((s) => s.outline)!
  expect(Math.abs(outline.outline!.y + 3 - button.y)).toBeLessThan(2)
})

test("E91 a page that an edit did not touch is not offered for it", async ({ app }) => {
  await leaveStyles(app)
  // The page that was left has these names as well, and had them before.
  await write(app, ['id="after"', 'id="after" className="mt-10 flex justify-start"'])
  await app.page.waitForTimeout(4500)
  await app.page.getByRole("link", { name: "Styles" }).click()
  await expect(app.page.locator("h2")).toBeVisible()
  // Longer than the offer would take to appear.
  await app.page.waitForTimeout(3000)
  await expect(show(app)).toBeHidden()
})

test("E92 a style of your own is not offered as one of an agent", async ({ app }) => {
  await leaveStyles(app)
  // No hook tells of this one, so it is the developer's.
  app.write("app/styles/card.module.css", ["#171717", "#dc2626"])
  await app.page.waitForTimeout(1500)
  await app.rewrite("app/globals.css", ["@layer base {", ".nobody { color: red; }\n@layer base {"])
  await app.page.waitForTimeout(4500)
  await app.page.getByRole("link", { name: "Styles" }).click()
  await expect(app.page.locator("h2")).toHaveCSS("color", "rgb(220, 38, 38)")
  // Longer than the offer would take to appear.
  await app.page.waitForTimeout(3000)
  await expect(show(app)).toBeHidden()
})

test("E62 missed edits outlive a reload", async ({ app }) => {
  await app.open("/live")
  await app.turn("hidden")
  await write(app, ["A line below everything", "Words from behind the tab"])
  await expect(app.page.locator("#below")).toHaveText("Words from behind the tab")
  // Until the edit has been noted. No cue is drawn that could be waited for.
  await app.page.waitForTimeout(500)
  await app.turn("visible")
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
  const wait = await clockOf(app)
  await app.open("/live")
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
  // Time in which the offer could wrongly go away.
  await app.page.waitForTimeout(300)
  await expect(again(app)).toHaveText("Replay 1 edit")
  await app.page.getByRole("button", { name: "Dismiss missed edits" }).click()
  await expect(again(app)).toBeHidden()
})

/** Three places are edited while the tab is hidden. */
async function missThree(app: App) {
  await app.open("/live")
  await app.turn("hidden")
  await write(app, ["Card title", "Title from behind"])
  await write(app, ["A line below everything", "Words from behind the tab"])
  await write(app, ["After the panel", "Panel from behind"])
  await expect(app.page.locator("#after")).toHaveText("Panel from behind")
  // Until the edit has been noted. No cue is drawn that could be waited for.
  await app.page.waitForTimeout(500)
  await app.turn("visible")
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
    // Frames without a cue, which show that the tour has really ended.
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
  // The last click must not count as an answer to the replay.
  await app.page.waitForTimeout(600)
  const from = (await app.samples()).length
  await show(app).click()
  expect((await rest(app, from)).some((s) => s.marked === "A line below everything")).toBe(true)
})

test("E70 a browser that a program controls shows the page as it is", async ({ app }) => {
  await app.page.addInitScript(() => localStorage.removeItem("hotpaint:motion"))
  await app.page.goto(`${app.server.url}/live`)
  // Long enough for the client to connect, if it wrongly started.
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
