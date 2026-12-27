import { randomUUID } from "node:crypto"
import { named, type App, count, expect, test, travelled } from "./app"

const PAGE = "app/recipes/page.tsx"

/** A whole-file write, so no text hint narrows the target. */
async function write(app: App, file: string, from: string, to: string) {
  await app.rewrite(file, [from, to])
  return app.playback()
}

test("E24 a border color travels on the copy and the tag says what changed", async ({ app }) => {
  await app.open("/recipes")
  const samples = await write(app, PAGE, "2px solid #171717", "2px solid #dc2626")
  expect(count(samples, named)).toBe(1)
  const colors = samples.flatMap((s) => (s.proxyBorder ? [s.proxyBorder] : []))
  expect(colors[0]).toBe("rgb(23, 23, 23)")
  expect(new Set(colors).size).toBeGreaterThan(2)
  expect(samples.some((s) => s.note.startsWith("border"))).toBe(true)
  await expect(app.page.getByText("Bordered note")).toHaveCSS(
    "border-top-color",
    "rgb(220, 38, 38)",
  )
})

test("E25 a gradient cannot be rebuilt, so a line sweeps the box", async ({ app }) => {
  await app.open("/recipes")
  const box = (await app.page.locator("#card").boundingBox())!
  const samples = await write(
    app,
    PAGE,
    "width: 240, height: 40 }}",
    'width: 240, height: 40, backgroundImage: "linear-gradient(#eeeeee, #999999)" }}',
  )
  expect(count(samples, named)).toBe(1)
  expect(samples.every((s) => !s.proxy)).toBe(true)
  const scans = samples.flatMap((s) => (s.scan ? [s.scan.x] : []))
  // Where it begins, where it ends and something in between, however few frames there are.
  expect(new Set(scans).size).toBeGreaterThan(2)
  expect(Math.abs(scans[0]! - box.x)).toBeLessThan(4)
  expect(scans.at(-1)! - scans[0]!).toBeGreaterThan(box.width * 0.6)
  expect(samples.some((s) => s.note === "background-image")).toBe(true)
})

test("E26 an italic line is selected and crossfades from its old look", async ({ app }) => {
  await app.open("/recipes")
  const samples = await write(
    app,
    PAGE,
    "style={{ width: 240 }}>Plain words",
    'style={{ width: 240, fontStyle: "italic" }}>Plain words',
  )
  expect(count(samples, named)).toBe(1)
  expect(samples.some((s) => s.marked === "Plain words")).toBe(true)
  expect(samples.some((s) => s.lines === 2)).toBe(true)
  expect(samples.some((s) => s.note === "style normal → italic")).toBe(true)
  await expect(app.page.getByText("Plain words")).toHaveCSS("font-style", "italic")
})

test("E27 more padding is drawn as bands that grow", async ({ app }) => {
  await app.open("/recipes")
  const samples = await write(
    app,
    PAGE,
    'padding: 8, background: "#eeeeee", width: 240',
    'padding: 24, background: "#eeeeee", width: 240',
  )
  expect(count(samples, named)).toBe(1)
  const banded = samples.filter((s) => s.bands.length > 0)
  expect(banded[0]!.bands).toHaveLength(4)
  const heights = banded.map((s) => s.bands[0]!.height)
  expect(heights[0]!).toBeLessThan(12)
  expect(Math.max(...heights)).toBeGreaterThan(22)
  expect(samples.some((s) => s.note === "padding 8px → 24px")).toBe(true)
  // The paragraph itself grows with the bands instead of standing there in its new size.
  const grown = travelled(samples, (s) => s.padded?.height)
  expect(grown.distance).toBeGreaterThan(30)
  expect(grown.heldUntilCue && grown.oneWay).toBe(true)
  expect(grown.leap).toBeLessThan(0.4)
  await expect(app.page.getByText("Padded text")).toHaveCSS("padding-top", "24px")
  expect(await app.page.evaluate(() => document.getAnimations().length)).toBe(0)
})

test("E28 a rotation turns the outline", async ({ app }) => {
  await app.open("/recipes")
  const samples = await write(
    app,
    PAGE,
    'style={{ width: 120, background: "#eeeeee" }}>Turned',
    'style={{ width: 120, background: "#eeeeee", rotate: "20deg" }}>Turned',
  )
  expect(count(samples, named)).toBe(1)
  const turns = new Set(
    samples.flatMap((s) => (s.outlineTransform?.startsWith("matrix") ? [s.outlineTransform] : [])),
  )
  expect(turns.size).toBeGreaterThan(2)
  expect(samples.some((s) => s.note === "transform")).toBe(true)
  // The paragraph itself turns with its outline instead of standing there already turned.
  const turned = travelled(samples, (s) => s.turned?.height)
  expect(turned.distance).toBeGreaterThan(20)
  expect(turned.heldUntilCue && turned.oneWay).toBe(true)
  expect(turned.leap).toBeLessThan(0.4)
  await expect(app.page.getByText("Turned")).toHaveCSS("rotate", "20deg")
  expect(await app.page.evaluate(() => document.getAnimations().length)).toBe(0)
})

test("E29 five items in a new layout get one pointer and five outlines", async ({ app }) => {
  await app.open("/recipes")
  const samples = await write(
    app,
    PAGE,
    'justifyContent: "flex-start"',
    'justifyContent: "flex-end"',
  )
  expect(count(samples, named)).toBe(1)
  expect(Math.max(...samples.map((s) => s.ghosts))).toBe(5)
  expect(Math.max(...samples.map((s) => s.pointers))).toBe(1)
  expect(samples.every((s) => !s.proxy)).toBe(true)
  expect(samples.some((s) => s.note === "layout")).toBe(true)
  // The items themselves glide inside their outlines instead of standing in their new places.
  const moved = travelled(samples, (s) => s.item?.x)
  expect(moved.distance).toBeGreaterThan(100)
  expect(moved.heldUntilCue && moved.oneWay).toBe(true)
  expect(moved.leap).toBeLessThan(0.4)
  expect(await app.page.evaluate(() => document.getAnimations().length)).toBe(0)
})

test("E30 a new paragraph appears with an outline around it", async ({ app }) => {
  await app.open("/recipes")
  const samples = await write(app, PAGE, "{/* slot */}", "<p>Brand new line</p>")
  expect(count(samples, named)).toBe(1)
  const box = (await app.page.getByText("Brand new line").boundingBox())!
  const outline = samples.findLast((s) => s.outline)!.outline!
  expect(Math.abs(outline.y - (box.y - 3))).toBeLessThan(1)
  expect(samples.some((s) => s.note === "added")).toBe(true)
})

test("E31 a removed paragraph leaves a dashed outline and no pointer", async ({ app }) => {
  await app.open("/recipes")
  const box = (await app.page.locator("p", { has: app.page.locator("mark") }).boundingBox())!
  await app.rewrite(PAGE, [/<p>\s*<mark>Marked words<\/mark>\s*<\/p>/.exec(app.read(PAGE))![0], ""])
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  expect(samples.some((s) => s.dashed)).toBe(true)
  expect(samples.every((s) => !s.pointer)).toBe(true)
  const outline = samples.find((s) => s.dashed)!.outline!
  expect(Math.abs(outline.y - (box.y - 3))).toBeLessThan(1)
  expect(samples.some((s) => s.note === "removed")).toBe(true)
})

test("E32 a new page background gets a frame and never a fill", async ({ app }) => {
  await app.open("/recipes")
  const samples = await write(
    app,
    "app/layout.tsx",
    "<body>",
    '<body style={{ background: "#fef3c7" }}>',
  )
  expect(samples.some((s) => s.frame)).toBe(true)
  expect(samples.every((s) => !s.pointer && !s.proxy)).toBe(true)
  expect(count(samples, named)).toBe(1)
  // The page takes its new color while the frame is there, not before.
  const colors = samples.map((s) => s.pageColor).filter(Boolean)
  // WebKit writes the same transparent start with the channels of the color to come.
  const seeThrough = (color: string) => color.endsWith(", 0)")
  const first = samples.findIndex((s) => s.frame)
  const early = samples.slice(0, first).flatMap((s) => (s.pageColor ? [s.pageColor] : []))
  expect(early.length).toBeGreaterThan(0)
  expect(early.filter((color) => color !== colors[0] && !seeThrough(color))).toEqual([])
  // On a slow computer the first picture with the frame is already a little on the way.
  const during = samples.slice(first).map((s) => s.pageColor)
  expect(new Set(during).size).toBeGreaterThan(2)
  expect(colors.at(-1)).toBe("rgb(254, 243, 199)")
})

test("E33 text in a mark element is typed like any other text", async ({ app }) => {
  await app.open("/recipes")
  await app.edit(PAGE, "Marked words", "Marked phrase")
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  expect(samples.some((s) => s.marked === "Marked words")).toBe(true)
  await expect(app.page.locator("mark")).toHaveText("Marked phrase")
})

test("E34 a change inside an svg sweeps the whole drawing", async ({ app }) => {
  await app.open("/recipes")
  const box = (await app.page.locator("#icon").boundingBox())!
  const samples = await write(app, PAGE, 'r="10"', 'r="18"')
  expect(count(samples, named)).toBe(1)
  const scan = samples.find((s) => s.scan)!.scan!
  expect(Math.abs(scan.y - box.y)).toBeLessThan(1)
  expect(Math.abs(scan.height - box.height)).toBeLessThan(1)
})

test("E35 what a page keeps changing by itself is never Claude's", async ({ app }) => {
  await app.open("/restless")
  // Long enough for every kind of change to show its rhythm.
  await app.page.waitForTimeout(4000)
  const from = await app.page.evaluate(() => performance.now())
  // An operation is open, which is when a wrong label would be possible.
  const call = { id: randomUUID(), file: "app/restless/page.tsx", tool: "Write" as const }
  await app.hook({ ...call, phase: "PreToolUse" })
  await app.hook({ ...call, phase: "PostToolUse" })
  // Longer than a change could take to be explained by the edit.
  await app.page.waitForTimeout(3000)
  const samples = (await app.samples()).filter((sample) => sample.t >= from)
  expect(count(samples, (s) => s.tag || s.pointer || s.outline)).toBe(0)
})

test("E38 an element pushed around by earlier edits is still shown when it is edited", async ({
  app,
}) => {
  await app.open("/recipes")
  // Each of these moves the drawing further down without touching it.
  for (const [from, to] of [
    [
      'padding: 8, background: "#eeeeee", width: 240',
      'padding: 24, background: "#eeeeee", width: 240',
    ],
    [
      'padding: 24, background: "#eeeeee", width: 240',
      'padding: 40, background: "#eeeeee", width: 240',
    ],
    [
      'padding: 40, background: "#eeeeee", width: 240',
      'padding: 56, background: "#eeeeee", width: 240',
    ],
    [
      'padding: 56, background: "#eeeeee", width: 240',
      'padding: 72, background: "#eeeeee", width: 240',
    ],
  ] as const) {
    await app.edit(PAGE, from, to)
    // Until the cue of this edit is over, so that the next one is not folded into it.
    await app.page.waitForTimeout(2600)
  }
  const from = (await app.samples()).length
  await app.edit(PAGE, 'r="10"', 'r="18"')
  // Until the cue is over. Some of these have no name to wait for.
  await app.page.waitForTimeout(2600)
  const samples = (await app.samples()).slice(from)
  expect(count(samples, named)).toBe(1)
  expect(samples.some((s) => s.scan)).toBe(true)
})

test("E72 a button that moves and changes its colors takes its old text color along", async ({
  app,
}) => {
  await app.open("/")
  const file = "app/Hero.tsx"
  await app.rewrite(
    file,
    ["flex-start", "flex-end"],
    ['backgroundColor: "#171717"', 'backgroundColor: "#f2c14e"'],
    ['color: "white"', 'color: "#17302f"'],
  )
  const samples = await app.playback()
  expect(count(samples, named)).toBe(1)
  const colors = samples.flatMap((s) => (s.lineColor ? [s.lineColor] : []))
  // Dark text on the button that is still dark could not be read.
  expect(colors[0]).toBe("rgb(255, 255, 255)")
  expect(new Set(colors).size).toBeGreaterThan(2)
})
