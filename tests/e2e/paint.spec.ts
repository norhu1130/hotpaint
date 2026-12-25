import { expect } from "@playwright/test"
import { count, test } from "./app"

const PAGE = "app/paint/page.tsx"

type Words = {
  real: string
  hidden: boolean
  drawn: string | null
  masks: number
  patched: boolean
}

declare global {
  interface Window {
    words: Words[]
    /** The width of a panel, and how far its amount stands out of it, in every frame. */
    panel: { width: number; outside: number }[]
  }
}

/** In every frame: what the overlay writes, and whether the real words can be seen. */
function watch(selector: string) {
  window.words = []
  const read = () => {
    const root = document.querySelector("hotpaint-overlay")?.shadowRoot
    const target = document.querySelector(selector)!
    const style = getComputedStyle(target)
    const masks = [...(root?.querySelectorAll<HTMLElement>(".mask") ?? [])]
    window.words.push({
      real: target.textContent ?? "",
      hidden:
        style.getPropertyValue("-webkit-text-fill-color") === "rgba(0, 0, 0, 0)" &&
        (style.getPropertyValue("-webkit-background-clip") !== "text" ||
          style.backgroundImage === "none"),
      drawn: root?.querySelector(".line span:first-child")?.textContent ?? null,
      masks: masks.length,
      patched: masks.some((mask) => getComputedStyle(mask).backgroundColor !== "rgba(0, 0, 0, 0)"),
    })
    requestAnimationFrame(read)
  }
  read()
}

for (const [name, selector, from, to] of [
  ["on a gradient", "h1", "Words on a gradient", "Typed on a gradient"],
  ["made of a gradient", "h2", "Letters made of color", "Letters full of color"],
  ["over a drawing", "h3", "Over a drawing", "Above a drawing"],
] as const)
  test(`E73 words ${name} are typed, and nothing is painted over`, async ({ app }) => {
    await app.open("/paint")
    await app.page.evaluate(watch, selector)
    await app.edit(PAGE, from, to)
    const samples = await app.playback()
    expect(count(samples, (sample) => sample.marked === from)).toBe(1)
    const words = await app.page.evaluate(() => window.words)
    const changed = words.filter((word) => word.real === to)
    // The old words stay until the cue, then the new ones are written letter by letter.
    expect(new Set(changed.map((word) => word.drawn)).size).toBeGreaterThan(5)
    expect(changed.some((word) => word.patched)).toBe(false)
    // Never both at once, and never neither.
    expect(changed.filter((word) => word.hidden !== word.masks > 0)).toEqual([])
    expect(changed.at(-1)).toMatchObject({ hidden: false, masks: 0 })
    await expect(app.page.locator(selector)).not.toHaveAttribute("style", /fill/)
  })

test("E74 lines on a gradient fade from the old words to the new ones", async ({ app }) => {
  await app.open("/paint")
  await app.page.evaluate(watch, "#lines")
  await app.edit(PAGE, "A few words that need", "Other words which take")
  const samples = await app.playback()
  expect(samples.some((sample) => sample.block?.startsWith("A few words"))).toBe(true)
  const words = await app.page.evaluate(() => window.words)
  expect(words.some((word) => word.patched)).toBe(false)
  expect(words.some((word) => word.hidden)).toBe(true)
  expect(words.at(-1)).toMatchObject({ hidden: false, masks: 0 })
})

test("E75 Escape brings hidden words back at once", async ({ app }) => {
  await app.open("/paint")
  await app.page.evaluate(watch, "h1")
  await app.edit(PAGE, "Words on a gradient", "Typed on a gradient")
  await app.page.waitForFunction(() => window.words.at(-1)?.hidden)
  await app.page.keyboard.press("Escape")
  await expect
    .poll(() => app.page.evaluate(() => window.words.at(-1)))
    .toMatchObject({ hidden: false, masks: 0 })
})

test("E76 words that are translucent as a whole keep the plain outline", async ({ app }) => {
  await app.open("/paint")
  await app.edit(PAGE, "Half there", "Hardly there")
  const samples = await app.playback()
  expect(samples.some((sample) => sample.outline)).toBe(true)
  expect(samples.every((sample) => sample.marked === null)).toBe(true)
})

for (const [id, line] of [
  ["centered", "A rather long line that makes the whole panel wide"],
  ["leading", "Another long line that makes this panel wide"],
] as const)
  test(`E77 nothing sticks out of a ${id} panel that shrinks with its words`, async ({ app }) => {
    await app.open("/paint")
    await app.page.evaluate((id) => {
      window.panel = []
      const read = () => {
        const panel = document.getElementById(id)!
        const { right, width } = panel.getBoundingClientRect()
        const amount = panel.querySelector("span:last-child")!.getBoundingClientRect()
        window.panel.push({ width, outside: amount.right - right })
        requestAnimationFrame(read)
      }
      read()
    }, id)
    await app.edit(PAGE, line, "Short line")
    await app.playback()
    const frames = await app.page.evaluate(() => window.panel)
    expect(Math.max(...frames.map((frame) => frame.outside))).toBeLessThanOrEqual(1)
    // Words that begin at the left do not mind the old width, so the panel shrinks in view.
    if (id === "leading")
      expect(new Set(frames.map((frame) => Math.round(frame.width))).size).toBeGreaterThan(4)
  })
