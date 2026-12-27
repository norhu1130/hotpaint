import { randomUUID } from "node:crypto"
import { type App, breakable, expect, test } from "./app"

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

for (const [name, before, after] of [
  ["a key", (app: App) => app.page.keyboard.press("Meta"), async () => {}],
  [
    "a new tab that makes the page smaller",
    (app: App) => app.page.setViewportSize({ width: 1280, height: 740 }),
    async () => {},
  ],
  [
    "a tab that closes and makes the page larger",
    async () => {},
    (app: App) => app.page.setViewportSize({ width: 1280, height: 860 }),
  ],
] as const)
  test(`E93 ${name} right at the switch loses no edit`, async ({ app }) => {
    await app.open()
    await before(app)
    await app.turn("hidden")
    await app.edit("app/Hero.tsx", "Build faster", "Build something amazing")
    await expect(app.page.locator("h1")).toHaveText("Build something amazing")
    // Until the edit has been noted. No cue is drawn that could be waited for.
    await app.page.waitForTimeout(500)
    await after(app)
    await app.turn("visible")
    await expect(show(app)).toHaveText("Show 1 missed edit")
  })

test("E94 an edit that is on its way when the tab is hidden is kept", async ({ app }) => {
  await app.open("/live")
  await app.page.evaluate(() => {
    const look = () => {
      const { trail } = document.querySelector<Element & { trail: string[] }>("hotpaint-overlay")!
      if (!trail.some((line) => line.includes("file changed"))) return void setTimeout(look, 1)
      Object.defineProperty(document, "visibilityState", {
        get: () => "hidden",
        configurable: true,
      })
      document.dispatchEvent(new Event("visibilitychange"))
    }
    look()
  })
  await write(app, ["A line below everything", "Words on their way"])
  await expect(app.page.locator("#below")).toHaveText("Words on their way")
  // Longer than an open edit waits for the page.
  await app.page.waitForTimeout(4000)
  await app.turn("visible")
  await expect(show(app)).toHaveText("Show 1 missed edit")
})

for (const first of ["nothing", "a resize"])
  test(`E95 cues that are cut off by a hidden tab are offered again, after ${first}`, async ({
    app,
  }) => {
    await app.open("/live")
    await write(app, ["A line below everything", "A longer line that takes a while to type"])
    await app.page.waitForFunction(() => window.samples.some((s) => s.marked))
    await write(app, ["Sized box", "Another box"])
    await expect
      .poll(async () => (await app.trail()).filter((line) => line.includes("shown:")).length)
      .toBe(2)
    // Safari shows its tab bar right before the tab is hidden.
    if (first === "a resize")
      await app.page.evaluate(() => window.dispatchEvent(new Event("resize")))
    await app.turn("hidden")
    await app.page.waitForTimeout(300)
    await app.turn("visible")
    await expect(show(app)).toHaveText("Show 2 missed edits")
  })

for (const back of ["before", "after"] as const)
  test(`E96 edits are kept when the connection breaks off and is back ${back} the return`, async ({
    app,
  }) => {
    await breakable(app)
    await app.open("/live")
    // Longer than a page counts as freshly loaded.
    await app.page.waitForTimeout(5500)
    await app.turn("hidden")
    await app.page.evaluate(() => window.breakOff(true))
    await write(app, ["A line below everything", "Words from a gap"])
    await expect(app.page.locator("#below")).toHaveText("Words from a gap")
    await app.page.waitForTimeout(500)
    if (back === "after") await app.turn("visible")
    await app.page.evaluate(() => window.breakOff(false))
    await expect(app.chip).toHaveText("Hotpaint · Connected", { timeout: 15_000 })
    await app.page.waitForTimeout(500)
    if (back === "before") {
      await app.turn("visible")
      await expect(show(app)).toHaveText("Show 1 missed edit")
    } else await expect.poll(async () => (await app.samples()).some((s) => s.tag)).toBe(true)
  })

test("E97 a class that came with a full load is pointed out", async ({ app }) => {
  await app.open("/styles")
  await app.turn("hidden")
  await app.rewrite(STYLES, ["bg-neutral-900", "bg-blue-600"])
  await app.page.waitForTimeout(800)
  await app.page.reload()
  await expect(show(app)).toHaveText("Show 1 missed edit")
})

test("E98 words next to other elements are found after a full load", async ({ app }) => {
  await app.open("/live")
  await app.turn("hidden")
  await write(app, ["plain end.", "a new end."])
  await app.page.waitForTimeout(800)
  await app.page.reload()
  await expect.poll(async () => (await app.samples()).some((s) => s.tag)).toBe(true)
})

test("E99 an edit whose agent is known only after the return is kept", async ({ app }) => {
  await app.open("/live")
  await app.turn("hidden")
  app.write("app/live/page.tsx")
  const id = randomUUID()
  await app.send("PreToolUse", id, "Bash", { command: "a script" })
  await app.rewrite("app/live/page.tsx", ["A line below everything", "Words of a script"])
  await expect(app.page.locator("#below")).toHaveText("Words of a script")
  await app.turn("visible")
  await app.page.waitForTimeout(700)
  await app.send("PostToolUse", id, "Bash", { command: "a script" }, 1500)
  await expect(show(app)).toHaveText("Show 1 missed edit")
})

test("E100 an edit is kept when the page was left before it was measured", async ({ app }) => {
  await app.page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (!document.querySelector("hotpaint-overlay")) return
      observer.disconnect()
      Object.defineProperty(document, "visibilityState", {
        get: () => "hidden",
        configurable: true,
      })
      document.dispatchEvent(new Event("visibilitychange"))
    }).observe(document, { childList: true, subtree: true })
  })
  await app.page.goto(`${app.server.url}/live`)
  await expect(app.chip).toHaveText("Hotpaint · Connected")
  await write(app, ["A line below everything", "Words for nobody yet"])
  await expect(app.page.locator("#below")).toHaveText("Words for nobody yet")
  await app.page.waitForTimeout(1500)
  await app.turn("visible")
  await expect
    .poll(async () =>
      (await app.trail()).some((line) => /1 of 1 places|: 1 places carry/.test(line)),
    )
    .toBe(true)
})

test("E101 a page that gave up on the bridge tries again on the return", async ({ app }) => {
  await breakable(app)
  await app.open("/live")
  await app.turn("hidden")
  await app.page.evaluate(() => window.breakOff(true, true))
  await write(app, ["A line below everything", "Words from a long gap"])
  await expect(app.chip).toHaveText("Hotpaint · DOM only", { timeout: 15_000 })
  await app.page.evaluate(() => window.breakOff(false))
  await app.turn("visible")
  await expect(app.chip).toHaveText("Hotpaint · Connected")
  await expect.poll(async () => (await app.samples()).some((s) => s.tag)).toBe(true)
})

const lost = (app: App) => app.page.getByRole("button", { name: /not located/ })
const goTo = (app: App, path: string) =>
  app.page.evaluate((path) => window.next!.router.push(path), path)

test("E102 of two edits at once, the one of another page is offered there", async ({ app }) => {
  await app.open("/live")
  // The first is still waiting for the page when the second changes it.
  await app.rewrite(STYLES, ["bg-neutral-900", "bg-blue-600"])
  await write(app, ["A line below everything", "Words of this page"])
  await app.page.waitForTimeout(4500)
  await goTo(app, "/styles")
  await expect(show(app)).toHaveText("Show 1 missed edit")
  await expect(lost(app)).toBeHidden()
})

test("E103 an edit that came without a connection is found behind a hidden tab", async ({
  app,
}) => {
  await breakable(app)
  await app.open("/live")
  await app.page.evaluate(() => window.breakOff(true))
  await write(app, ["A line below everything", "Words from a gap"])
  await expect(app.page.locator("#below")).toHaveText("Words from a gap")
  await app.page.waitForTimeout(1500)
  await app.turn("hidden")
  await app.page.evaluate(() => window.breakOff(false))
  await expect(app.chip).toHaveText("Hotpaint · Connected", { timeout: 15_000 })
  await app.page.waitForTimeout(500)
  await app.turn("visible")
  await expect.poll(async () => (await app.samples()).some((s) => s.tag)).toBe(true)
})

test("E104 an edit that cannot be found is counted until that is dismissed", async ({ app }) => {
  await app.open("/live")
  await app.turn("hidden")
  // A color in a style attribute leaves no words to look for once the page is loaded anew.
  await write(app, ['background: "#dbeafe"', 'background: "#fecaca"'])
  await app.page.waitForTimeout(800)
  await app.page.reload()
  await expect(lost(app)).toHaveText("1 edit not located ×")
  await app.page.reload()
  await expect(lost(app)).toHaveText("1 edit not located ×")
  await lost(app).click()
  await expect(lost(app)).toBeHidden()
  await app.page.reload()
  await app.page.waitForTimeout(3000)
  await expect(lost(app)).toBeHidden()
})

test("E105 an edit of another page is not called lost", async ({ app }) => {
  await app.open("/live")
  await app.rewrite("app/styles/card.module.css", ["#171717", "#dc2626"])
  await app.page.waitForTimeout(6000)
  expect((await app.trail()).some((line) => /ends: elsewhere/.test(line))).toBe(true)
  await expect(lost(app)).toBeHidden()
})

test("E107 a style out of view that no word leads to is counted as lost", async ({ app }) => {
  await app.page.setViewportSize({ width: 1280, height: 120 })
  await app.open("/live")
  await write(app, ['background: "#f5f5f4"', 'background: "#fecaca"'])
  await expect(lost(app)).toHaveText("1 edit not located ×")
})

for (const file of [PAGE, "app/styles/card.module.css"])
  test(`E109 a style is missed also where the pointer is by now, ${file}`, async ({ app }) => {
    const [path, target, from, to] =
      file === PAGE
        ? ["/live", "#sized", "#dbeafe", "#fecaca"]
        : ["/styles", "h2", "#171717", "#dc2626"]
    await app.open(path)
    await app.turn("hidden")
    const place = app.page.locator(target!)
    const property = file === PAGE ? "background-color" : "color"
    const old = await place.evaluate(
      (node, name) => getComputedStyle(node).getPropertyValue(name),
      property,
    )
    await app.rewrite(file, [from!, to!])
    await expect(place).not.toHaveCSS(property, old)
    await app.page.waitForTimeout(500)
    await place.hover()
    await app.turn("visible")
    await expect(show(app)).toHaveText("Show 1 missed edit")
  })

test("E106 an edit whose hook comes very late is still the one of the agent", async ({ app }) => {
  await app.open("/live")
  // What follows an edit of an agent at once counts as the work of its formatter.
  await app.page.waitForTimeout(2500)
  app.write(PAGE, ["A line below everything", "Words of a slow computer"])
  await expect
    .poll(async () => (await app.trail()).some((line) => line.endsWith("owner user")))
    .toBe(true)
  await app.page.waitForTimeout(1500)
  await app.send("PostToolUse", randomUUID(), "Bash", { command: "a script" }, 5000)
  await expect.poll(async () => (await app.samples()).some((s) => s.tag)).toBe(true)
})

test("E110 an edit whose agent was named while the connection was gone is offered", async ({
  app,
}) => {
  await breakable(app)
  await app.open("/live")
  await app.turn("hidden")
  app.write(PAGE, ["A line below everything", "Words of nobody yet"])
  await expect
    .poll(async () => (await app.trail()).some((line) => line.includes("tab is hidden")))
    .toBe(true)
  await app.page.evaluate(() => window.breakOff(true))
  await app.send("PostToolUse", randomUUID(), "Bash", { command: "a script" }, 3000)
  await app.page.evaluate(() => window.breakOff(false))
  await expect(app.chip).toHaveText("Hotpaint · Connected", { timeout: 15_000 })
  await app.page.waitForTimeout(500)
  await app.turn("visible")
  await expect.poll(async () => (await app.samples()).some((s) => s.tag)).toBe(true)
})

test("E111 none of many edits is dropped after a full load", async ({ app }) => {
  await app.open("/live")
  await app.page.goto("about:blank")
  const texts = ["Card title", "Sized box", "A line that will go", "A line below everything"]
  texts.push("First in the panel", "Last in the panel", "After the panel", "bold part")
  for (const [i, text] of texts.entries()) {
    await write(app, [text, `Words number ${i}`])
    await app.page.waitForTimeout(200)
  }
  await app.page.goto(`${app.server.url}/live`)
  await expect(show(app)).toHaveText("Show 2 missed edits")
})

test("E112 what comes into view behind a hidden tab was there all along", async ({ app }) => {
  await app.page.setViewportSize({ width: 1280, height: 330 })
  await app.open("/live")
  await app.turn("hidden")
  await write(app, ["<span>Sized box</span>", ""], ["height: 40, marginTop: 16", "height: 0"])
  await expect(app.page.locator("#sized span")).toHaveCount(0)
  await app.page.waitForTimeout(500)
  await app.turn("visible")
  const returned = async () => (await app.trail()).find((line) => line.includes("return:"))
  await expect.poll(returned).toContain("1 of 1 places")
})

test("E113 a late hook does not cost an edit that the page has not followed yet", async ({
  app,
}) => {
  await app.open("/live")
  const says = (words: string) =>
    expect
      .poll(async () => (await app.trail()).some((line) => line.includes(words)), {
        intervals: [20],
      })
      .toBe(true)
  // What follows an edit of an agent at once counts as the work of its formatter.
  await app.page.waitForTimeout(2500)
  app.write(STYLES, ["bg-neutral-900", "bg-blue-600"])
  await says("owner user")
  await app.send("PostToolUse", randomUUID(), "Bash", { command: "a script" }, 5000)
  await says("owner claude")
  // The page is even slower than the hook.
  await app.page.evaluate(() => {
    document.querySelector<HTMLElement>("#sized")!.style.background = "#fecaca"
  })
  const samples = await app.playback()
  expect(samples.some((s) => s.tag?.startsWith("Claude"))).toBe(true)
})

test("E114 a change right before the tab is hidden is kept, however doubtful", async ({ app }) => {
  await app.open("/live")
  await app.page.waitForTimeout(2500)
  await app.page.mouse.click(1000, 500)
  await app.page.waitForTimeout(600)
  app.write(STYLES, ["bg-neutral-900", "bg-blue-600"])
  await app.page.evaluate(async () => {
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
    const { trail } = document.querySelector<Element & { trail: string[] }>("hotpaint-overlay")!
    while (!trail.some((line) => line.includes("file changed"))) await wait(5)
    // A rule for the whole page does not say which edit it belongs to.
    const style = document.createElement("style")
    style.textContent = "body { color: #b91c1c }"
    document.head.append(style)
    // Until it is measured, and before anybody has decided whose it is.
    await wait(300)
  })
  await app.turn("hidden")
  await app.send("PostToolUse", randomUUID(), "Bash", { command: "a script" }, 3000)
  await app.page.waitForTimeout(300)
  await app.turn("visible")
  await expect(show(app)).toBeVisible()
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
  await app.page.waitForFunction(
    (from) => window.samples.slice(from).some((s) => s.marked === "Card title"),
    from,
  )
  await write(app, ["Sized box", "Live box"])
  await expect(show(app)).toBeHidden({ timeout: 20_000 })
  await expect(all(app)).toBeHidden()
  // On a busy computer the live one can come after the last of the others.
  await app.page.waitForFunction(
    (from) => window.samples.slice(from).some((s) => s.marked === "Sized box"),
    from,
  )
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
  // On a busy computer the page follows late, so the clicks go on until it did, and a bit longer.
  const below = app.page.locator("#below")
  for (let after = 0; after < 5;) {
    await app.page.mouse.click(900, 600)
    await app.page.waitForTimeout(80)
    if ((await below.textContent())?.trim() === "Edited during a click") after++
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
