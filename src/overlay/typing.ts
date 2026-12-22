import type { TargetChange } from "../runtime/types"
import {
  blockCover,
  measureText,
  maskFor,
  surfaceOf,
  textLine,
  type TEXT_STYLES,
  type TextMetrics,
} from "./facsimile"
import type { Stage } from "./root"
import type { Clock } from "./timing"
import type { Travel } from "./travel"

/** Splitting these would break shaping or visual order. */
const JOINED_SCRIPT =
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Tamil}\p{Script=Thai}\p{Script=Khmer}\p{Script=Myanmar}]/u
const LONG_TEXT = 24
const MAX_GRAPHEMES = 80

export function graphemes(text: string): string[] | null {
  if (typeof Intl === "undefined" || !("Segmenter" in Intl) || JOINED_SCRIPT.test(text)) return null
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)
  return Array.from(segments, (part) => part.segment)
}

export const textDuration = (after: string) => (after.length > LONG_TEXT ? 1400 : 1100)

let ruler: CanvasRenderingContext2D | null = null

/** Old text can be wider than the new box. It may spill to the right over empty space only. */
function canSpill(target: Element, text: string, { content, align }: TextMetrics): boolean {
  if (align !== "left") return false
  ruler ??= document.createElement("canvas").getContext("2d")
  if (!ruler) return false
  const style = getComputedStyle(target)
  ruler.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  const right = content.x + content.width
  const extra = ruler.measureText(text).width - content.width
  if (extra <= 0) return false
  const plain = /^(transparent|rgba\(0, 0, 0, 0\))$/.test(style.backgroundColor)
  return [0.25, 0.5, 1].every((part) => {
    const hit = document.elementFromPoint(right + extra * part + 1, content.y + content.height / 2)
    return hit === target || (plain && hit !== null && hit.contains(target))
  })
}

export function cover(
  target: Element,
  text: string,
  old: Partial<Record<(typeof TEXT_STYLES)[number], string>> = {},
) {
  const metrics = measureText(target)
  const surface = metrics && surfaceOf(target, true)
  if (!metrics || !surface) return null
  const { content } = metrics
  const origin = { x: content.x - 1, y: content.y - 1 }
  const mask = maskFor({ ...origin, width: content.width + 2, height: content.height + 2 }, surface)
  const line = textLine(target, metrics, origin, old)
  const span = document.createElement("span")
  span.textContent = text
  line.append(span)
  mask.append(line)
  if (canSpill(target, text, metrics)) mask.style.overflow = "visible"
  return { mask, line, old: span, origin, metrics }
}

/** The earlier value of a text node, where one was seen to change. */
export type OldText = (node: Text) => string | undefined

const canSplit = (units: string[] | null): units is string[] =>
  units !== null && units.length <= MAX_GRAPHEMES

/** Keeps the old text in place until this edit is played. Null when it cannot be drawn. */
export const holdText = (
  target: Element,
  before: string,
  after: string,
  oldHeight: number,
  oldOf?: OldText,
) =>
  (canSplit(graphemes(after)) ? cover(target, before)?.mask : null) ??
  blockCover(target, before, oldHeight, oldOf)

/** Select the old text, then reveal the final text in its final position. */
export async function playText(
  stage: Stage,
  target: Element,
  change: TargetChange,
  clock: Clock,
  travel?: Travel,
  oldOf?: OldText,
) {
  const text = change.actions.find((action) => action.kind === "text")
  if (text?.kind !== "text") return
  const { before, after } = text
  const units = graphemes(after)
  const covered = canSplit(units) ? cover(target, before) : null
  const box = target.getBoundingClientRect()

  if (!covered || !units) {
    // Text of several lines, or in a script that cannot be split, is not typed. The old
    // text fades into the new one, or only the outline and pointer show where it is.
    const block = blockCover(target, before, change.before.rect.height, oldOf)
    if (block) stage.proxies.append(block)
    // With the old words in place, the outline starts around them and follows the new ones.
    const { width, height } = change.before.rect
    const from = block ? { x: box.x, y: box.y, width, height } : box
    await stage.cursor.moveTo(box.left + Math.min(24, box.width / 2), box.top + 8, 300, clock)
    stage.selection.show(from, true)
    await clock.wait(150)
    await Promise.all([
      stage.selection.moveTo(from, box, 500, clock, "ease-in-out"),
      travel?.run(clock, 500, "ease-in-out"),
      block
        ? clock.animate(block, [{ opacity: 1 }, { opacity: 0 }], 500, "ease-in-out")
        : clock.wait(500),
    ])
    block?.remove()
    await stage.selection.fade(clock)
    return
  }

  const { mask, line, old, origin } = covered
  const { content, glyphs } = covered.metrics
  stage.proxies.append(mask)

  const oldBox = old.getBoundingClientRect()
  const baseline = glyphs.y + glyphs.height * 0.72
  await stage.cursor.moveTo(Math.max(oldBox.left, content.x), baseline, 300, clock)
  old.className = "marked"
  stage.selection.show(box)
  await Promise.all([
    stage.cursor.moveTo(Math.min(oldBox.right, content.x + content.width), baseline, 130, clock),
    clock.wait(150),
  ])

  // The remainder stays laid out but hidden, so the last frame equals the real text.
  const shown = document.createElement("span")
  const rest = document.createElement("span")
  rest.className = "rest"
  const caret = document.createElement("div")
  caret.className = "caret"
  caret.style.height = `${glyphs.height}px`
  caret.style.top = "1px"
  line.replaceChildren(shown, rest)
  mask.append(caret)

  const duration = after.length > LONG_TEXT ? 800 : 500
  const started = performance.now()
  void travel?.run(clock, duration, "ease-in-out").catch(() => {})
  for (let count = 0; count <= units.length; count++) {
    shown.textContent = units.slice(0, count).join("")
    rest.textContent = units.slice(count).join("")
    // The line may be on its way together with the element. The pointer goes with both.
    const ridden = mask.getBoundingClientRect().left - origin.x
    const edge =
      (count === 0 ? rest.getBoundingClientRect().left : shown.getBoundingClientRect().right) -
      ridden
    caret.style.left = `${edge - origin.x}px`
    void stage.cursor.moveTo(edge + 4, baseline, 60, clock, "linear").catch(() => {})
    const due = started + clock.ms((duration * (count + 1)) / (units.length + 1))
    await clock.wait(Math.max(0, due - performance.now()) / clock.speed)
  }
  caret.remove()
  await clock.wait(100)
  mask.remove()
  await stage.selection.fade(clock, 100)
}
