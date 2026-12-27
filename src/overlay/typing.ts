import { isClear } from "../runtime/css"
import { actionOf, type TargetChange, type VisualAction } from "../runtime/types"
import {
  blockCover,
  isOnTop,
  isPaintedText,
  measureLabel,
  measureText,
  maskFor,
  paintText,
  surfaceOf,
  textLine,
  wear,
  type OldStyles,
  type TextMetrics,
} from "./facsimile"
import type { Stage } from "./root"
import { EASE_BOTH, SLOW_ACT, SLOW_REACH, STEP, type Clock } from "./timing"
import { repaint, Travel } from "./travel"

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
  const plain = isClear(style.backgroundColor)
  return [0.25, 0.5, 1].every((part) => {
    const hit = document.elementFromPoint(right + extra * part + 1, content.y + content.height / 2)
    return hit === target || (plain && hit !== null && hit.contains(target))
  })
}

export function cover(target: Element, text: string, old: OldStyles = {}) {
  const metrics = measureText(target)
  const surface = metrics && surfaceOf(target, true)
  if (!metrics || !surface) return null
  return coverLine(target, text, metrics, surface, old)
}

function coverLine(
  target: Element,
  text: string,
  metrics: TextMetrics,
  surface: string | null,
  old: OldStyles = {},
  widest = text,
) {
  const { content } = metrics
  const origin = { x: content.x - 1, y: content.y - 1 }
  const mask = maskFor({ ...origin, width: content.width + 2, height: content.height + 2 }, surface)
  const line = textLine(target, metrics, origin, old)
  const span = document.createElement("span")
  span.textContent = text
  line.append(span)
  mask.append(line)
  if (canSpill(target, widest, metrics)) mask.style.overflow = "visible"
  return { mask, line, old: span, origin, metrics }
}

/** The earlier value of a text node, where one was seen to change. */
type OldText = (node: Text) => string | undefined

const canSplit = (units: string[] | null): units is string[] =>
  units !== null && units.length <= MAX_GRAPHEMES

const FOLLOWS_COLOR = [
  "borderTopColor",
  "borderRightColor",
  "borderBottomColor",
  "borderLeftColor",
  "outlineColor",
  "boxShadow",
] as const

/**
 * Makes the words of the element invisible and leaves everything around them as it is. For
 * words on a gradient, a picture or a translucent box, where no patch could hide them. Null
 * when they cannot be hidden. Like every new travel of a cue it starts out switched off.
 */
function veilOf(target: Element): Travel | null {
  if (target.childElementCount > 0 || !isOnTop(target)) return null
  const real = getComputedStyle(target)
  const painted = isPaintedText(real)
  // Chromium cannot animate the fill of text alone. What is painted in the color of the text
  // as well gets its present color, so that only the words go.
  const frame: Keyframe = {
    offset: 0,
    color: "transparent",
    textDecorationColor: "transparent",
    textShadow: "none",
  }
  for (const name of FOLLOWS_COLOR) frame[name] = real[name]
  if (painted) Object.assign(frame, { backgroundImage: "none", backgroundColor: "transparent" })
  const veil = new Travel([{ element: target, frames: [frame] }])
  // An important rule of the page wins over an animation, and so does a fill of its own.
  const hidden =
    isClear(real.getPropertyValue("-webkit-text-fill-color")) &&
    !(painted && real.backgroundImage !== "none")
  veil.show(true)
  if (hidden) return veil
  veil.end()
  return null
}

type Covered = {
  mask: HTMLElement
  /** Hides the real words where the mask cannot. */
  veil: Travel | null
  /** A single line that can be typed. Without it the old words can only fade. */
  line: ReturnType<typeof coverLine> | null
  /** The new styles of that line, which begins in the old ones. */
  fresh?: OldStyles
}

/** Styles of the words themselves that can change together with them. */
const OF_WORDS = [
  "color",
  "fontWeight",
  "fontSize",
  "fontFamily",
  "fontStyle",
  "letterSpacing",
  "wordSpacing",
  "textTransform",
  "textDecorationLine",
  "textDecorationStyle",
  "textShadow",
] as const

const oldStyles = ({ actions }: TargetChange): OldStyles =>
  Object.fromEntries(
    actions.flatMap((action) =>
      action.kind === "style" && OF_WORDS.some((name) => name === action.property)
        ? [[action.property, action.from]]
        : [],
    ),
  )

/** What the element said between the old words and the new ones, as far as it can be typed. */
const wordsBetween = ({ via = [], before }: TargetChange): string[] =>
  via
    .map(({ text }) => text)
    .filter((text, i, all) => text !== (all[i - 1] ?? before.text) && canSplit(graphemes(text)))

/** The old words over the new ones, on any background. Null when they cannot be drawn. */
function coverText(
  target: Element,
  change: TargetChange,
  { before, after }: Extract<VisualAction, { kind: "text" }>,
  oldOf: OldText = () => undefined,
): Covered | null {
  const kept = repaint(change, target)
  const bare = kept && !kept.patch ? veilOf(target) : null
  const surface = bare ? null : (kept?.patch ?? surfaceOf(target, true))
  const veil = bare ?? (surface ? null : veilOf(target))
  const old = oldStyles(change)
  if (!surface && !veil) return null
  const metrics = canSplit(graphemes(after)) ? measureLabel(target) : null
  if (metrics) {
    const widest = [before, ...wordsBetween(change)].reduce((a, b) => (b.length > a.length ? b : a))
    const line = coverLine(target, before, metrics, surface, {}, widest)
    const at = metrics.content
    if (surface || paintText(line.line, target, at))
      return { mask: line.mask, veil, line, fresh: wear(line.line, old) }
  }
  const { height } = change.before.rect
  const mask = metrics && !surface ? null : blockCover(target, before, height, oldOf, surface, old)
  if (mask) return { mask, veil, line: null }
  veil?.end()
  return null
}

/** Keeps the old text in place until this edit is played. Null when it cannot be drawn. */
export const holdText = (...args: Parameters<typeof coverText>): Omit<Covered, "line"> | null =>
  coverText(...args)

/** Select the old text, then reveal the final text in its final position. */
export async function playText(
  stage: Stage,
  target: Element,
  change: TargetChange,
  clock: Clock,
  travel?: Travel,
  oldOf?: OldText,
) {
  const text = actionOf(change, "text")
  if (!text) return
  const { after } = text
  const units = graphemes(after)
  const covered = coverText(target, change, text, oldOf)
  if (covered?.veil) stage.veils.push(covered.veil)
  const box = target.getBoundingClientRect()
  if (!covered?.line || !units) return crossfade(stage, box, change, covered, clock, travel)

  const { mask, line, old, origin } = covered.line
  const { content, glyphs } = covered.line.metrics
  stage.proxies.append(mask)

  const oldBox = old.getBoundingClientRect()
  const baseline = glyphs.y + glyphs.height * 0.72
  /** Goes over the words that stand there, which are typed over next. */
  const select = async (words: HTMLElement, right: number) => {
    words.className = "marked"
    stage.selection.show(box)
    await Promise.all([
      stage.cursor.moveTo(Math.min(right, content.x + content.width), baseline, 130, clock),
      clock.wait(150),
    ])
  }
  await stage.cursor.moveTo(Math.max(oldBox.left, content.x), baseline, SLOW_REACH, clock)
  await select(old, oldBox.right)

  // The remainder stays laid out but hidden, so the last frame equals the real text.
  const shown = document.createElement("span")
  const rest = document.createElement("span")
  rest.className = "rest"
  const caret = document.createElement("div")
  caret.className = "caret"
  caret.style.height = `${glyphs.height}px`
  caret.style.top = "1px"
  wear(line, covered.fresh ?? {})
  line.replaceChildren(shown, rest)
  mask.append(caret)

  const type = async (letters: string[], duration: number) => {
    shown.className = ""
    const started = performance.now()
    for (let count = 0; count <= letters.length; count++) {
      shown.textContent = letters.slice(0, count).join("")
      rest.textContent = letters.slice(count).join("")
      // The line may be on its way together with the element. The pointer goes with both.
      const ridden = mask.getBoundingClientRect().left - origin.x
      const edge =
        (count === 0 ? rest.getBoundingClientRect().left : shown.getBoundingClientRect().right) -
        ridden
      caret.style.left = `${edge - origin.x}px`
      void stage.cursor.moveTo(edge + 4, baseline, 60, clock, "linear").catch(() => {})
      const due = started + clock.ms((duration * (count + 1)) / (letters.length + 1))
      await clock.wait(Math.max(0, due - performance.now()) / clock.speed)
    }
  }
  for (const words of wordsBetween(change)) {
    await type(graphemes(words)!, STEP / 2)
    await clock.wait(STEP / 2)
    await select(shown, shown.getBoundingClientRect().right)
  }
  const duration = after.length > LONG_TEXT ? 800 : 500
  void travel?.run(clock, duration, EASE_BOTH).catch(() => {})
  await type(units, duration)
  caret.remove()
  await clock.wait(100)
  mask.remove()
  covered.veil?.end()
  await stage.selection.fade(clock, 100)
}

/**
 * Text of several lines, or in a script that cannot be split, is not typed. The old text
 * fades into the new one, or only the outline and pointer show where it is.
 */
async function crossfade(
  stage: Stage,
  box: DOMRect,
  change: TargetChange,
  covered: Covered | null,
  clock: Clock,
  travel?: Travel,
) {
  const block = covered?.mask
  if (block) stage.proxies.append(block)
  // With the old words in place, the outline starts around them and follows the new ones.
  const { width, height } = change.before.rect
  const from = block ? { x: box.x, y: box.y, width, height } : box
  const x = box.left + Math.min(24, box.width / 2)
  await stage.cursor.moveTo(x, box.top + 8, SLOW_REACH, clock)
  stage.selection.show(from, true)
  await clock.wait(150)
  await Promise.all([
    stage.selection.moveTo(from, box, SLOW_ACT, clock, EASE_BOTH),
    travel?.run(clock, SLOW_ACT, EASE_BOTH),
    covered?.veil?.run(clock, SLOW_ACT, EASE_BOTH),
    block
      ? clock.animate(block, [{ opacity: 1 }, { opacity: 0 }], SLOW_ACT, EASE_BOTH)
      : clock.wait(SLOW_ACT),
  ])
  block?.remove()
  covered?.veil?.end()
  await stage.selection.fade(clock)
}
