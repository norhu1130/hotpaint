import { randomUUID } from "node:crypto"
import { type App, type Box, count, expect, type Sample, test, travelled, rebuilt } from "./app"

const PAGE = "app/live/page.tsx"
const named = (sample: { tag: string | null }) => sample.tag !== null

/** A whole-file write, so no text hint narrows the target. */
async function write(app: App, ...replacements: [string, string][]) {
  const call = { id: randomUUID(), file: PAGE, tool: "Write" as const }
  await app.hook({ ...call, phase: "PreToolUse" })
  app.write(PAGE, ...replacements)
  await app.hook({ ...call, phase: "PostToolUse" })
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
  expect(moved.between).toBeGreaterThan(3)
  // The outline goes with the card.
  const apart = samples.flatMap((s) =>
    s.outline && s.live.card && s.pointer ? [Math.abs(s.outline.x + 3 - s.live.card.x)] : [],
  )
  expect(Math.max(...apart)).toBeLessThan(12)
  expect(await noneLeft(app)).toBe(0)
})

test("E40 a new width is taken by the element as its outline is pulled", async ({ app }) => {
  await app.open("/live")
  const samples = await write(app, ["width: 200, height: 40", "width: 320, height: 40"])
  expect(count(samples, named)).toBe(1)
  const grown = travelled(samples, (s) => s.live.sized?.width)
  expect(grown.distance).toBeGreaterThan(100)
  expect(grown.heldUntilCue && grown.oneWay).toBe(true)
  expect(grown.between).toBeGreaterThan(3)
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
  expect(new Set(colors).size).toBeGreaterThan(4)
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
  expect(pushed.between).toBeGreaterThan(3)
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
  expect(new Set(opacities).size).toBeGreaterThan(4)
  const pushed = travelled(samples, (s) => s.live.below?.y)
  expect(pushed.distance).toBeGreaterThan(15)
  expect(pushed.heldUntilCue && pushed.oneWay).toBe(true)
  expect(pushed.between).toBeGreaterThan(3)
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
  expect(pulled.between).toBeGreaterThan(3)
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
  expect(pushed.between).toBeGreaterThan(3)
  expect(await noneLeft(app)).toBe(0)
})

test("E46 a box that gets more content grows while the content makes room", async ({ app }) => {
  await app.open("/live")
  const samples = await write(app, ["{/* panel slot */}", '<p key="new">New in the panel</p>'])
  expect(count(samples, named)).toBe(1)
  const grown = travelled(samples, (s) => s.live.panel?.height)
  expect(grown.distance).toBeGreaterThan(15)
  expect(grown.heldUntilCue && grown.oneWay).toBe(true)
  expect(grown.between).toBeGreaterThan(3)
  const pushed = travelled(samples, (s) => s.live.after?.y)
  expect(pushed.distance).toBeGreaterThan(15)
  expect(pushed.heldUntilCue && pushed.oneWay).toBe(true)
  expect(pushed.between).toBeGreaterThan(3)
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
  const call = { id: randomUUID(), file: PAGE, tool: "Write" as const }
  await app.hook({ ...call, phase: "PreToolUse" })
  app.write(PAGE, ['"flex-start"', '"flex-end"'])
  await app.hook({ ...call, phase: "PostToolUse" })
  // Half way: the card is neither where it was nor where it belongs.
  await app.page.waitForFunction(() => {
    const { samples } = window as unknown as { samples: { live: { card: { x: number } } }[] }
    const first = samples.find((s) => s.live.card)!.live.card.x
    return samples.at(-1)!.live.card.x - first > 100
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
const SLOT: [string, string] = ["{/* slot */}", '<p key="fresh" id="fresh">Brand new line</p>']
const RED = 'style={{ color: "#dc2626" }}'

function expectMoved(samples: Sample[], read: (sample: Sample) => number | undefined) {
  const moved = travelled(samples, read)
  expect(moved.distance).toBeGreaterThan(15)
  expect(moved.heldUntilCue && moved.oneWay).toBe(true)
  expect(moved.between).toBeGreaterThan(3)
}

test("E51 an edited element that is also pushed aside goes along with its cue", async ({ app }) => {
  await app.open("/live")
  const samples = await write(app, SLOT, ['id="below">', `id="below" ${RED}>`])
  expect(Math.max(...samples.map((s) => s.outlines.length))).toBe(2)
  expectMoved(samples, (s) => s.live.below?.y)
  const { frames, worst } = apart(samples, (s) => s.live.below)
  expect(frames).toBeGreaterThan(10)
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
  expect(frames).toBeGreaterThan(10)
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
    const call = { id: randomUUID(), file: PAGE, tool: "Write" as const }
    await app.hook({ ...call, phase: "PreToolUse" })
    app.write(PAGE, replacement)
    await app.hook({ ...call, phase: "PostToolUse" })
  }
  await send('"flex-start"', '"flex-end"')
  await app.page.waitForFunction(() =>
    (window as unknown as { samples: { tag: string | null }[] }).samples.some((s) => s.tag),
  )
  await send("take two lines in a narrow column.", more)
  await send("a third line of words.", "a third line of words, and with a fourth line after it.")
  const samples = await app.playback()
  await app.page.waitForTimeout(300)
  const values = samples.flatMap((s) => (s.live.below ? [s.live.below.y] : []))
  expect(values.at(-1)! - values[0]!).toBeGreaterThan(40)
  for (let i = 1; i < values.length; i++) {
    expect(values[i]!).toBeGreaterThanOrEqual(values[i - 1]! - 1)
    expect(values[i]! - values[i - 1]!).toBeLessThan(16)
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
  await app.page.waitForTimeout(1500)
  // Where the box and the words of the last item are, frame by frame.
  await app.page.evaluate(() => {
    const seen: { box: number; words: number }[] = []
    Object.assign(window, { seen })
    const read = () => {
      const words = [...document.querySelectorAll("h2")].find((h) => h.textContent === "Buns")
      const boxes = [...document.querySelectorAll("li")].map((li) => li.getBoundingClientRect().y)
      const y = words!.getBoundingClientRect().y
      seen.push({ words: y, box: Math.min(...boxes.map((box) => Math.abs(y - 8 - box))) })
      requestAnimationFrame(read)
    }
    read()
  })
  const call = { id: randomUUID(), file: LIST, tool: "Write" as const }
  await app.hook({ ...call, phase: "PreToolUse" })
  app.write(LIST, ["<h2>Rye</h2>", `<h2>Wheat</h2><p>Wheat at 9 pm</p></li>${item}<h2>Rye</h2>`])
  await app.hook({ ...call, phase: "PostToolUse" })
  await app.playback()
  const seen = await app.page.evaluate(
    () => (window as unknown as { seen: { box: number; words: number }[] }).seen,
  )
  expect(seen.at(-1)!.words - seen[0]!.words).toBeGreaterThan(40)
  // The words never leave the box they stand in, and nothing jumps.
  expect(Math.max(...seen.map((s) => s.box))).toBeLessThan(2)
  const steps = seen.slice(1).map((s, i) => s.words - seen[i]!.words)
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
  await app.page.waitForTimeout(200)
  const samples = await write(app, ["width: 200, height: 40", "width: 320, height: 40"])
  const grown = travelled(samples, (s) => s.live.sized?.width)
  expect(grown.distance).toBeGreaterThan(100)
  expect(grown.heldUntilCue).toBe(true)
  expect(grown.oneWay).toBe(true)
})
