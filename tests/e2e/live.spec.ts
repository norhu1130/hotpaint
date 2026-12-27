import {
  named,
  type App,
  type Box,
  count,
  expect,
  framesIn,
  type Sample,
  test,
  travelled,
  rebuilt,
} from "./app"

const PAGE = "app/live/page.tsx"

/** A whole-file write, so no text hint narrows the target. */
async function write(app: App, ...replacements: [string, string][]) {
  await app.rewrite(PAGE, ...replacements)
  return app.playback()
}

const noneLeft = (app: App) => app.page.evaluate(() => document.getAnimations().length)

test("E39 a card with elements inside is carried itself, without a copy", async ({ app }) => {
  await app.open("/live")
  const samples = await write(app, ['"flex-start"', '"flex-end"'])
  expect(count(samples, named)).toBe(1)
  expect(samples.every((s) => !s.proxy)).toBe(true)
  const moved = travelled(samples, (s) => s.live.card?.x)
  expect(moved.distance).toBeGreaterThan(300)
  expect(moved.heldUntilCue && moved.oneWay).toBe(true)
  expect(moved.leap).toBeLessThan(0.4)
  // The outline goes with the card.
  const apart = samples.flatMap(({ outline, live, pointer, clock }) =>
    outline && live.card && pointer
      ? [{ clock, card: live.card.x, by: Math.abs(outline.x + 3 - live.card.x) }]
      : [],
  )
  // It failed once in WebKit for an unknown reason, so a failure lists every frame.
  expect(Math.max(...apart.map(({ by }) => by)), JSON.stringify(apart)).toBeLessThan(12)
  expect(await noneLeft(app)).toBe(0)
})

test("E40 a new width is taken by the element as its outline is pulled", async ({ app }) => {
  await app.open("/live")
  const samples = await write(app, ["width: 200, height: 40", "width: 320, height: 40"])
  expect(count(samples, named)).toBe(1)
  const grown = travelled(samples, (s) => s.live.sized?.width)
  expect(grown.distance).toBeGreaterThan(100)
  expect(grown.heldUntilCue && grown.oneWay).toBe(true)
  expect(grown.leap).toBeLessThan(0.4)
  await expect(app.page.locator("#sized")).toHaveCSS("width", "320px")
  expect(await noneLeft(app)).toBe(0)
})

test("E41 the color of a box with elements inside changes on the box itself", async ({ app }) => {
  await app.open("/live")
  const samples = await write(app, [
    'background: "#eeeeee", padding: 12',
    'background: "#fde68a", padding: 12',
  ])
  expect(count(samples, named)).toBe(1)
  expect(samples.every((s) => !s.scan && !s.proxy)).toBe(true)
  const colors = samples.flatMap((s) => (s.cardColor ? [s.cardColor] : []))
  // The old color is still there while the pointer is on its way.
  const cue = samples.find(named)!.t
  const early = samples.filter((s) => s.cardColor && s.t <= cue + 150)
  expect(early.every((s) => s.cardColor === colors[0])).toBe(true)
  expect(new Set(colors).size).toBeGreaterThan(2)
  await expect(app.page.locator("#card")).toHaveCSS("background-color", "rgb(253, 230, 138)")
  expect(await noneLeft(app)).toBe(0)
})

test("E42 text of several lines fades from the old words, and what is below makes room", async ({
  app,
}) => {
  await app.open("/live")
  const old = "A paragraph that is long enough to take two lines in a narrow column."
  const fresh = `${old} It now goes on for a while, so that it needs more lines than before.`
  await app.edit(PAGE, old, fresh)
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  // The old words are there in the first frame of the cue, and no new word is typed.
  expect(samples.find(named)!.block).toBe(old)
  expect(samples.every((s) => s.marked === null)).toBe(true)
  const pushed = travelled(samples, (s) => s.live.below?.y)
  expect(pushed.distance).toBeGreaterThan(15)
  expect(pushed.heldUntilCue && pushed.oneWay).toBe(true)
  expect(pushed.leap).toBeLessThan(0.4)
  await expect(app.page.locator("#long")).toHaveText(fresh)
  expect(await noneLeft(app)).toBe(0)
})

test("E43 a new element comes into view while the rest makes room", async ({ app }) => {
  await app.open("/live")
  const samples = await write(app, ["{/* slot */}", '<p key="fresh" id="fresh">Brand new line</p>'])
  expect(count(samples, named)).toBe(1)
  const opacities = samples.flatMap((s) =>
    s.freshOpacity === null ? [] : [Number(s.freshOpacity)],
  )
  expect(opacities[0]).toBe(0)
  expect(opacities.at(-1)).toBe(1)
  for (let i = 1; i < opacities.length; i++)
    expect(opacities[i]!).toBeGreaterThanOrEqual(opacities[i - 1]!)
  expect(new Set(opacities).size).toBeGreaterThan(2)
  const pushed = travelled(samples, (s) => s.live.below?.y)
  expect(pushed.distance).toBeGreaterThan(15)
  expect(pushed.heldUntilCue && pushed.oneWay).toBe(true)
  expect(pushed.leap).toBeLessThan(0.4)
  expect(await noneLeft(app)).toBe(0)
})

test("E44 a removed element fades where it was while the rest closes the gap", async ({ app }) => {
  await app.open("/live")
  const samples = await write(app, [
    /<p key="gone" id="gone">\s*A line that will go\s*<\/p>/.exec(app.read(PAGE))![0],
    "",
  ])
  expect(count(samples, named)).toBe(1)
  expect(samples.find(named)!.pieces).toEqual(["A line that will go"])
  expect(samples.some((s) => s.dashed)).toBe(true)
  const pulled = travelled(samples, (s) => s.live.below?.y)
  expect(pulled.distance).toBeGreaterThan(15)
  expect(pulled.heldUntilCue && pulled.oneWay).toBe(true)
  expect(pulled.leap).toBeLessThan(0.4)
  expect(await noneLeft(app)).toBe(0)
})

test("E45 a wider gap starts between the items where they stood", async ({ app }) => {
  await app.open("/live")
  const first = (await app.page.locator("#gapped li").first().boundingBox())!
  const samples = await write(app, ["gap: 8,", "gap: 32,"])
  expect(count(samples, named)).toBe(1)
  const banded = samples.filter((s) => s.bands.length > 0)
  expect(banded[0]!.bands).toHaveLength(2)
  const band = banded[0]!.bands[0]!
  expect(Math.abs(band.x - (first.x + first.width))).toBeLessThan(3)
  expect(band.width).toBeLessThan(14)
  expect(Math.max(...banded.map((s) => s.bands[0]!.width))).toBeGreaterThan(28)
  const pushed = travelled(samples, (s) => s.live.last?.x)
  expect(pushed.distance).toBeGreaterThan(40)
  expect(pushed.heldUntilCue && pushed.oneWay).toBe(true)
  expect(pushed.leap).toBeLessThan(0.4)
  expect(await noneLeft(app)).toBe(0)
})

test("E46 a box that gets more content grows while the content makes room", async ({ app }) => {
  await app.open("/live")
  const samples = await write(app, ["{/* panel slot */}", '<p key="new">New in the panel</p>'])
  expect(count(samples, named)).toBe(1)
  const grown = travelled(samples, (s) => s.live.panel?.height)
  expect(grown.distance).toBeGreaterThan(15)
  expect(grown.heldUntilCue && grown.oneWay).toBe(true)
  expect(grown.leap).toBeLessThan(0.4)
  const pushed = travelled(samples, (s) => s.live.after?.y)
  expect(pushed.distance).toBeGreaterThan(15)
  expect(pushed.heldUntilCue && pushed.oneWay).toBe(true)
  expect(pushed.leap).toBeLessThan(0.4)
  expect(await noneLeft(app)).toBe(0)
})

test("E47 words around a bold part fade from what they were", async ({ app }) => {
  await app.open("/live")
  await app.edit(PAGE, "plain end.", "plain end with quite a few more words than it had.")
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  expect(samples.find(named)!.block?.replace(/\s+/g, " ").trim()).toBe(
    "Plain start bold part plain end.",
  )
  const pushed = travelled(samples, (s) => s.live.after?.y)
  expect(pushed.distance).toBeGreaterThan(15)
  expect(pushed.heldUntilCue && pushed.oneWay).toBe(true)
  expect(await noneLeft(app)).toBe(0)
})

test("E48 a click while an element is on its way ends the cue at once", async ({ app }) => {
  await app.open("/live")
  await app.rewrite(PAGE, ['"flex-start"', '"flex-end"'])
  // Half way: the card is neither where it was nor where it belongs.
  await app.page.waitForFunction(() => {
    const { samples } = window
    const first = samples.find((s) => s.live.card)!.live.card!.x
    return samples.at(-1)!.live.card!.x - first > 100
  })
  await app.page.mouse.click(40, 700)
  const after = await app.page.evaluate(() => ({
    animations: document.getAnimations().length,
    x: document.getElementById("card")!.getBoundingClientRect().right,
    edge: document.querySelector("main")!.getBoundingClientRect().right,
    drawn: document.querySelector("hotpaint-overlay")!.shadowRoot!.querySelectorAll(".selection")
      .length,
  }))
  expect(after.animations).toBe(0)
  expect(Math.abs(after.x - after.edge)).toBeLessThan(1)
  expect(after.drawn).toBe(0)
})

/** Largest distance between an element and the outline nearest to it, while outlines show. */
function apart(samples: Sample[], read: (sample: Sample) => Box | null) {
  const gaps = samples.flatMap((sample) => {
    const box = read(sample)
    if (!box || sample.outlines.length < 2) return []
    return [Math.min(...sample.outlines.map((o) => Math.abs(o.y + 3 - box.y)))]
  })
  return { frames: gaps.length, worst: Math.max(...gaps) }
}

/** The value of a property of `#probe` in every painted frame, and what the overlay shows then. */
function watchProbe(property: string) {
  const seen: Window["probe"] = []
  Object.assign(window, { probe: seen })
  const read = new ResizeObserver(() => {
    const root = document.querySelector("hotpaint-overlay")!.shadowRoot!
    const cue = [...root.querySelectorAll(".tag, .marked, .block")].map((node) => node.textContent)
    const value = getComputedStyle(document.querySelector("#probe")!).getPropertyValue(property)
    seen.push({ t: performance.now(), cue: cue.join(" "), value })
  })
  const next = () => {
    requestAnimationFrame(next)
    read.unobserve(document.body)
    read.observe(document.body)
  }
  next()
}

const FILL = "background-color"
for (const [name, probe, from, to, property, cue] of [
  ["a fill", "background: '#171717' }}>Save", "#171717", "#4f46e5", FILL, "fill"],
  [
    "a fill with a transition",
    "transition: 'all 150ms', background: '#171717' }}>Save",
    "#171717",
    "#4f46e5",
    FILL,
    "fill",
  ],
  [
    "a gradient",
    "background: 'none' }}>Save",
    "'none'",
    "'linear-gradient(red, blue)'",
    "background-image",
    "background-image",
  ],
  [
    "words and a fill",
    "background: '#171717' }}>Save",
    "#171717' }}>Save",
    "#4f46e5' }}>Store",
    FILL,
    "Save",
  ],
  [
    "words next to an icon and a fill",
    "background: '#171717' }}><svg width='9' height='9' />Save",
    "#171717' }}><svg width='9' height='9' />Save",
    "#4f46e5' }}><svg width='9' height='9' />Store",
    FILL,
    "Save",
  ],
] as const)
  test(`E78 ${name} that waits for its turn does not show early`, async ({ app }) => {
    app.write(PAGE, [
      "{/* slot */}",
      `<button key="probe" id="probe" style={{ color: "#fff", ${probe}</button>`,
    ])
    await rebuilt()
    await app.open("/live")
    await expect(app.page.locator("#probe")).toBeVisible()
    await app.page.waitForTimeout(1500)
    await app.page.evaluate(watchProbe, property)
    await app.edit(PAGE, "A line below everything", "Other words below everything")
    await app.page.waitForFunction(() => window.samples.some((s) => s.marked))
    await app.edit(PAGE, from, to)
    await app.playback()
    const seen = await app.page.evaluate(() => window.probe)
    const turn = seen.findIndex((frame) => frame.cue.includes(cue))
    expect(turn).toBeGreaterThan(0)
    expect(new Set(seen.slice(0, turn).map(({ value }) => value)).size).toBe(1)
    expect(seen.at(-1)!.value).not.toBe(seen[0]!.value)
    expect(await noneLeft(app)).toBe(0)
  })

test("E80 what is changed beyond the limit of six turns together with the rest", async ({
  app,
}) => {
  const items = `<ol key="crowd">{[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
    <li key={n} id={n === 9 ? "probe" : undefined} style={{ color: "#171717" }}>Item {n}</li>
  ))}</ol>`
  app.write(PAGE, ["{/* slot */}", items])
  await rebuilt()
  await app.open("/live")
  await expect(app.page.locator("#probe")).toBeVisible()
  await app.page.waitForTimeout(1500)
  await app.page.evaluate(watchProbe, "color")
  await app.edit(PAGE, "#171717", "#dc2626")
  await app.playback()
  const seen = await app.page.evaluate(() => window.probe)
  // By time and not by frames, which take longer in a busy browser.
  const start = seen.find(({ cue }) => cue.includes("Claude"))!.t
  const early = seen.filter(({ t }) => t < start + 150)
  expect(new Set(early.map(({ value }) => value)).size).toBe(1)
  expect(new Set(seen.map(({ value }) => value)).size).toBeGreaterThan(3)
  await expect(app.page.locator("#probe")).toHaveCSS("color", "rgb(220, 38, 38)")
  expect(await noneLeft(app)).toBe(0)
})

test("E81 what the page did before an edit is not shown as part of it", async ({ app }) => {
  await app.open("/live")
  await app.page.locator("#sized").evaluate((element) => element.remove())
  await app.page.waitForTimeout(1600)
  await app.edit(PAGE, "A line below everything", "Other words below everything")
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  expect(samples.every((s) => !s.note.includes("removed"))).toBe(true)
})

test("E79 a bar without words is followed, whatever its tag", async ({ app }) => {
  const bar = (color: string) =>
    `<i key="bar" style={{ display: "block", width: 200, height: 12, background: "${color}" }} />`
  app.write(PAGE, ["{/* slot */}", bar("#3c4048")])
  await rebuilt()
  await app.open("/live")
  await expect(app.page.locator("main i").first()).toBeVisible()
  await app.page.waitForTimeout(1500)
  await app.edit(PAGE, "#3c4048", "#f06450")
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  expect(samples.some((s) => s.note.startsWith("fill"))).toBe(true)
})

const BADGE = `<my-badge key="badge" id="fresh" style={{ background: "#3c4048", color: "#ffffff" }}>New</my-badge>`

test("E82 an element with a name of its own is followed like any other", async ({ app }) => {
  app.write(PAGE, ["{/* slot */}", BADGE])
  await rebuilt()
  await app.open("/live")
  await expect(app.page.locator("my-badge")).toHaveText("New")
  await app.edit(PAGE, ">New<", ">Updated<")
  const typed = await app.playback()
  expect(count(typed, named)).toBe(1)
  expect(typed.some((s) => s.marked === "New")).toBe(true)
  await app.baseline()
  await app.page.evaluate(() => (window.samples.length = 0))
  await app.edit(PAGE, "#3c4048", "#f06450")
  const filled = await app.playback()
  expect(count(filled, named)).toBe(1)
  expect(filled.some((s) => s.note.startsWith("fill"))).toBe(true)
  expect(await noneLeft(app)).toBe(0)
})

test("E83 the settings change the speed at once and are kept", async ({ app }) => {
  await app.open("/live")
  const duration = async (from: string, to: string) => {
    await app.page.evaluate(() => (window.samples.length = 0))
    await app.edit(PAGE, from, to)
    const cue = (await app.playback()).filter(named)
    await app.baseline()
    return cue.at(-1)!.t - cue[0]!.t
  }
  const usual = await duration("A line below everything", "Other words below everything")
  const settings = app.page.getByRole("button", { name: "Hotpaint settings" })
  await settings.click()
  await app.page.getByRole("radio", { name: "Slow" }).check()
  await app.page.keyboard.press("Escape")
  await expect(app.page.getByRole("radio", { name: "Slow" })).toBeHidden()
  await expect(settings).toBeFocused()
  await app.baseline()
  const slow = await duration("After the panel", "Some way behind the panel, further down")
  expect(slow / usual).toBeGreaterThan(1.6)
  await app.page.reload()
  await expect(app.chip).toHaveText("Hotpaint · Connected")
  await settings.click()
  await expect(app.page.getByRole("radio", { name: "Slow" })).toBeChecked()
  // A click anywhere else closes it.
  await app.page.mouse.click(5, 5)
  await expect(app.page.getByRole("radio", { name: "Slow" })).toBeHidden()
})

test("E84 added and removed elements come and go at once when that is chosen", async ({ app }) => {
  await app.open("/live")
  await app.page.getByRole("button", { name: "Hotpaint settings" }).click()
  await app.page.getByRole("checkbox", { name: "Animate added and removed elements" }).uncheck()
  await app.page.keyboard.press("Escape")
  await app.baseline()
  await app.rewrite(PAGE, SLOT)
  await expect(app.page.locator("#fresh")).toBeVisible()
  expect((await app.quiet()).every((s) => !s.tag && !s.outline)).toBe(true)
  expect((await app.trail()).some((line) => line.includes("turned off"))).toBe(true)
  // What else an edit does is still shown, with the new element in its place from the start.
  const samples = await write(app, [SLOT[1], ""], ["After the panel", "Behind the panel"])
  expect(count(samples, named)).toBe(1)
  expect(samples.every((s) => !s.dashed)).toBe(true)
  expect(samples.some((s) => s.marked === "After the panel")).toBe(true)
  expect(await noneLeft(app)).toBe(0)
})

test("E85 a list that is made anew with the same items gets no cue", async ({ app }) => {
  await app.open("/live")
  await app.page.locator("#gapped").evaluate((list) => (window.old = list))
  await app.rewrite(PAGE, ['<ul id="gapped"', '<ul key="anew" id="gapped"'])
  await expect
    .poll(() => app.page.evaluate(() => document.getElementById("gapped") !== window.old))
    .toBe(true)
  expect((await app.quiet()).every((s) => !s.tag && !s.outline)).toBe(true)
})

const SLOT: [string, string] = ["{/* slot */}", '<p key="fresh" id="fresh">Brand new line</p>']
const RED = 'style={{ color: "#dc2626" }}'

function expectMoved(samples: Sample[], read: (sample: Sample) => number | undefined) {
  const moved = travelled(samples, read)
  expect(moved.distance).toBeGreaterThan(15)
  expect(moved.heldUntilCue && moved.oneWay).toBe(true)
  expect(moved.leap).toBeLessThan(0.4)
}

test("E51 an edited element that is also pushed aside goes along with its cue", async ({ app }) => {
  await app.open("/live")
  const samples = await write(app, SLOT, ['id="below">', `id="below" ${RED}>`])
  expect(Math.max(...samples.map((s) => s.outlines.length))).toBe(2)
  expectMoved(samples, (s) => s.live.below?.y)
  const { frames, worst } = apart(samples, (s) => s.live.below)
  expect(frames).toBeGreaterThan(2)
  expect(worst).toBeLessThan(2)
  expect(await noneLeft(app)).toBe(0)
})

test("E52 a box around an edited element makes room with it", async ({ app }) => {
  await app.open("/live")
  const samples = await write(app, SLOT, ['<p key="first">', `<p key="first" ${RED}>`])
  expect(Math.max(...samples.map((s) => s.outlines.length))).toBe(2)
  expectMoved(samples, (s) => s.live.panel?.y)
  expectMoved(samples, (s) => s.live.first?.y)
  expectMoved(samples, (s) => s.live.after?.y)
  const { frames, worst } = apart(samples, (s) => s.live.first)
  expect(frames).toBeGreaterThan(2)
  expect(worst).toBeLessThan(2)
  expect(await noneLeft(app)).toBe(0)
})

test("E53 a box grows with its content when several places in it changed", async ({ app }) => {
  await app.open("/live")
  const samples = await write(
    app,
    ["{/* panel slot */}", '<p key="new">New in the panel</p>'],
    ['<p key="first">', `<p key="first" ${RED}>`],
  )
  expect(Math.max(...samples.map((s) => s.outlines.length))).toBe(2)
  expectMoved(samples, (s) => s.live.panel?.height)
  expectMoved(samples, (s) => s.live.after?.y)
  expect(await noneLeft(app)).toBe(0)
})

test("E54 an edit that replaces a waiting one keeps what both pushed aside", async ({ app }) => {
  await app.open("/live")
  const more = "take two lines in a narrow column. And then it goes on with a third line of words."
  const send = async (...replacement: [string, string]) => {
    await app.rewrite(PAGE, replacement)
  }
  await send('"flex-start"', '"flex-end"')
  await app.page.waitForFunction(() => window.samples.some((s) => s.tag))
  await send("take two lines in a narrow column.", more)
  await send("a third line of words.", "a third line of words, and with a fourth line after it.")
  // An app that compiles slowly gets the later edits after the first cue is over.
  await app.page.waitForFunction(() => document.body.innerText.includes("a fourth line after it."))
  // The frames after the cue count too: nothing may jump back.
  await app.page.waitForFunction(() => {
    const { samples } = window
    const now = samples.at(-1)!.t
    const drawn = samples.findLast((s) => s.outline || s.pointer || s.tag || s.proxies > 0)
    return drawn !== undefined && now - drawn.t > 1000
  })
  const samples = await app.samples()
  const seen = samples.flatMap(({ clock, live }) =>
    live.below ? [{ clock, y: live.below.y }] : [],
  )
  expect(seen.at(-1)!.y - seen[0]!.y).toBeGreaterThan(40)
  for (const [i, { clock, y }] of seen.slice(1).entries()) {
    const before = seen[i]!
    expect(y).toBeGreaterThanOrEqual(before.y - 1)
    expect((y - before.y) / framesIn(clock - before.clock)).toBeLessThan(16)
  }
  expect(await noneLeft(app)).toBe(0)
})

test("E55 painted items of a list without keys make room as whole boxes", async ({ app }) => {
  const LIST = "app/list/page.tsx"
  const item = '<li style={{ background: "#dbeafe", padding: 8 }}>'
  app.write(LIST, ...Array.from({ length: 4 }, (): [string, string] => ["<li>", item]))
  await rebuilt()
  await app.open("/list")
  await expect(app.page.locator("li").first()).toHaveCSS("padding-top", "8px")
  // The page has to be measured before the edit.
  await app.page.waitForTimeout(1500)
  // Where the box and the words of the last item are, frame by frame.
  await app.page.evaluate(() => {
    const seen: { clock: number; box: number; words: number }[] = []
    Object.assign(window, { seen })
    const read = () => {
      const words = [...document.querySelectorAll("h2")].find((h) => h.textContent === "Buns")
      const boxes = [...document.querySelectorAll("li")].map((li) => li.getBoundingClientRect().y)
      const y = words!.getBoundingClientRect().y
      seen.push({
        clock: Number(document.timeline.currentTime),
        words: y,
        box: Math.min(...boxes.map((box) => Math.abs(y - 8 - box))),
      })
      requestAnimationFrame(read)
    }
    read()
  })
  await app.rewrite(LIST, [
    "<h2>Rye</h2>",
    `<h2>Wheat</h2><p>Wheat at 9 pm</p></li>${item}<h2>Rye</h2>`,
  ])
  await app.playback()
  const seen = await app.page.evaluate(() => window.seen)
  expect(seen.at(-1)!.words - seen[0]!.words).toBeGreaterThan(40)
  // The words never leave the box they stand in, and nothing jumps.
  expect(Math.max(...seen.map((s) => s.box))).toBeLessThan(2)
  const steps = seen
    .slice(1)
    .map((s, i) => (s.words - seen[i]!.words) / framesIn(s.clock - seen[i]!.clock))
  expect(Math.max(...steps)).toBeLessThan(20)
  expect(Math.min(...steps)).toBeGreaterThan(-1)
})

test("E59 an edit that lands while the page is being measured shows no new look early", async ({
  app,
}) => {
  await app.open("/live")
  // A measurement waits for a transition of the page to end, here for up to 1.5 s.
  await app.page.evaluate(() => {
    const after = document.getElementById("after")!
    after.animate([{ letterSpacing: "0px" }, { letterSpacing: "1px" }], 4000)
    after.className = "changed"
  })
  // The page has to be measured before the edit.
  await app.page.waitForTimeout(200)
  const samples = await write(app, ["width: 200, height: 40", "width: 320, height: 40"])
  const grown = travelled(samples, (s) => s.live.sized?.width)
  expect(grown.distance).toBeGreaterThan(100)
  expect(grown.heldUntilCue).toBe(true)
  expect(grown.oneWay).toBe(true)
})
