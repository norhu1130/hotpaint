import { centerOf, px } from "../runtime/css"
import { REFLOW_MAX } from "../runtime/diff"
import { toViewport } from "../runtime/snapshot"
import { actionOf, JOIN, type Rect, type StyleName, type TargetChange } from "../runtime/types"
import { boxFrame, place } from "./box"
import { ghostOf, measureText } from "./facsimile"
import type { Stage } from "./root"
import { ACT, EASE, EASE_BOTH, FADE, REACH, STEP, type Clock } from "./timing"
import type { Travel } from "./travel"
import { cover } from "./typing"

function guide(stage: Stage, className: string, rect: Rect): HTMLElement {
  const element = document.createElement("div")
  element.className = className
  place(element, rect)
  stage.guides.append(element)
  return element
}

/**
 * Where the cue starts: the box of the element in its old look. When the element was also
 * pushed aside, the whole cue is moved along with it, see `followersOf`.
 */
const startOf = (target: Element, change: TargetChange, travel: Travel | undefined): Rect =>
  travel ? travel.old(() => target.getBoundingClientRect()) : toViewport(change.before.rect)

/** The element itself goes along with a cue that draws something else. */
async function along(
  cue: Promise<void>,
  travel: Travel | undefined,
  clock: Clock,
  delay: number,
  easing: string,
) {
  await Promise.all([cue, travel && clock.wait(delay).then(() => travel.run(clock, 400, easing))])
}

const styleOf = (change: TargetChange, property: StyleName) => {
  const action = change.actions.find(
    (candidate) => candidate.kind === "style" && candidate.property === property,
  )
  return action?.kind === "style" ? action : null
}

/**
 * A change that no copy can show: the element itself goes from its old look to the new one,
 * inside an outline that follows its size.
 */
export async function playLive(
  stage: Stage,
  target: Element,
  change: TargetChange,
  clock: Clock,
  travel: Travel,
) {
  const from = startOf(target, change, travel)
  const to = toViewport(change.after.rect)
  const focus = measureText(target)?.glyphs ?? to
  await stage.cursor.moveTo(
    focus.x + focus.width * 0.75,
    focus.y + focus.height * 0.7,
    REACH,
    clock,
  )
  stage.selection.show(from)
  if (change.via) await playThrough(stage, target, change.via.length + 1, clock, travel)
  else
    await Promise.all([
      travel.run(clock, ACT, EASE_BOTH),
      stage.selection.moveTo(from, to, ACT, clock, EASE_BOTH),
    ])
  await stage.selection.fade(clock)
}

/** Several looks one after another. The outline follows whatever size each of them has. */
async function playThrough(
  stage: Stage,
  target: Element,
  steps: number,
  clock: Clock,
  travel: Travel,
) {
  let playing = true
  const follow = () => {
    if (!playing || clock.signal.aborted) return
    stage.selection.show(target.getBoundingClientRect())
    requestAnimationFrame(follow)
  }
  follow()
  try {
    await travel.run(clock, STEP * steps, "linear")
  } finally {
    playing = false
  }
}

/** The element is new: it comes into view while its outline grows into place. */
export async function playAppear(stage: Stage, target: Element, clock: Clock, travel?: Travel) {
  const box = target.getBoundingClientRect()
  // A block can be much wider than its text. Point at what people look at.
  const middle = centerOf(measureText(target)?.glyphs ?? box)
  await stage.cursor.moveTo(middle.x, middle.y, REACH, clock)
  stage.selection.show(box, true)
  await Promise.all([
    // What stood here makes room first. The element comes into view once the place is free.
    travel && clock.wait(150).then(() => travel.run(clock, 250, "ease-in")),
    stage.cursor.press(clock),
    clock.animate(
      stage.selection.element,
      [
        { transform: "scale(.92)", opacity: 0.4 },
        { transform: "scale(1)", opacity: 1 },
      ],
      300,
    ),
  ])
  stage.selection.show(box)
  await clock.wait(100)
  await stage.selection.fade(clock)
}

/**
 * The element is gone: what was measured of it fades inside a dashed outline that shrinks
 * away. No pointer travels.
 */
export async function playLeave(stage: Stage, change: TargetChange, clock: Clock, still: boolean) {
  const leave = actionOf(change, "leave")
  if (!leave) return
  const rect = toViewport(leave.rect)
  const ghost = still ? null : ghostOf([change.before, ...leave.inside])
  if (ghost) stage.proxies.append(ghost)
  stage.selection.show(rect, false, true)
  stage.cursor.label(rect.x, rect.y)
  await clock.wait(still ? 550 : 250)
  await Promise.all([
    ghost && clock.animate(ghost, [{ opacity: 1 }, { opacity: 0 }], 300, "ease-out"),
    clock.animate(
      stage.selection.element,
      [
        { transform: "scale(1)", opacity: 1 },
        { transform: still ? "scale(1)" : "scale(.96)", opacity: 0 },
      ],
      still ? 150 : 300,
      "ease-out",
    ),
  ])
}

/** The page itself changed: a frame inside the viewport edge, never a fill. */
export async function playPage(stage: Stage, clock: Clock, travel?: Travel) {
  const edge = guide(stage, "frame", { x: 0, y: 0, width: innerWidth, height: innerHeight })
  stage.cursor.label(16, 44)
  await Promise.all([
    travel?.run(clock, 550, EASE_BOTH),
    clock.animate(edge, [{ opacity: 0 }, { opacity: 1 }], 150).then(() => clock.wait(ACT)),
  ])
  await clock.animate(edge, [{ opacity: 1 }, { opacity: 0 }], FADE, "ease-out")
}

/** A line crosses the element. If its old look is known, that gives way meanwhile. */
export async function playSweep(stage: Stage, target: Element, clock: Clock, travel?: Travel) {
  const box = target.getBoundingClientRect()
  const y = box.top + box.height / 2
  await stage.cursor.moveTo(box.left, y, REACH, clock)
  stage.selection.show(box)
  const line = { x: box.left, y: box.top, width: 2, height: box.height }
  const trail = guide(stage, "trail", { ...line, width: 0 })
  const scan = guide(stage, "scan", line)
  await Promise.all([
    clock.animate(
      scan,
      [{ transform: "translateX(0)" }, { transform: `translateX(${box.width - 2}px)` }],
      ACT,
      EASE_BOTH,
    ),
    clock.animate(trail, [{ width: "0px" }, { width: `${box.width}px` }], ACT, EASE_BOTH),
    stage.cursor.moveTo(box.right, y, ACT, clock, EASE_BOTH),
    travel?.run(clock, ACT, EASE_BOTH),
  ])
  scan.remove()
  trail.remove()
  await stage.selection.fade(clock)
}

/** Drag the handle on the side that moved most from the old bounds to the new ones. */
export async function playResize(
  stage: Stage,
  target: Element,
  change: TargetChange,
  clock: Clock,
  travel?: Travel,
) {
  const resize = actionOf(change, "resize")
  const from = startOf(target, change, travel)
  const to = toViewport(resize ? resize.to : change.after.rect)
  const delta = {
    left: to.x - from.x,
    right: to.x + to.width - (from.x + from.width),
    top: to.y - from.y,
    bottom: to.y + to.height - (from.y + from.height),
  }
  const wide = Math.max(Math.abs(delta.left), Math.abs(delta.right)) >= 1
  const tall = Math.max(Math.abs(delta.top), Math.abs(delta.bottom)) >= 1
  const atLeft = Math.abs(delta.left) > Math.abs(delta.right)
  const atTop = Math.abs(delta.top) > Math.abs(delta.bottom)
  const handle = (rect: Rect) =>
    [
      wide ? rect.x + (atLeft ? 0 : rect.width) : rect.x + rect.width / 2,
      tall ? rect.y + (atTop ? 0 : rect.height) : rect.y + rect.height / 2,
    ] as const
  await stage.cursor.moveTo(...handle(from), REACH, clock)
  stage.selection.show(from)
  await stage.cursor.press(clock)
  await Promise.all([
    travel?.run(clock, ACT, EASE),
    stage.cursor.moveTo(...handle(to), ACT, clock),
    stage.selection.moveTo(from, to, ACT, clock),
  ])
  await stage.selection.fade(clock)
}

/** Expand a one to four value shorthand to top, right, bottom, left. */
function sides(value: string): [number, number, number, number] {
  const parts = value.split(/\s+/).map(px)
  const top = parts[0] ?? 0
  const right = parts[1] ?? top
  return [top, right, parts[2] ?? top, parts[3] ?? right]
}

type Band = { from: Rect; to: Rect; grip: (rect: Rect) => readonly [number, number] }

/**
 * Bands for the sides of a padding (inside the border) or a margin (outside the box). Each
 * goes from its place on the old box to its place on the new one.
 */
function edgeBands(
  boxes: { from: Rect; to: Rect },
  inset: number[],
  from: number[],
  to: number[],
  outer: boolean,
) {
  const [top, right, bottom, left] = inset as [number, number, number, number]
  const baseOf = (box: Rect) =>
    outer
      ? box
      : {
          x: box.x + left,
          y: box.y + top,
          width: box.width - left - right,
          height: box.height - top - bottom,
        }
  const bases = { from: baseOf(boxes.from), to: baseOf(boxes.to) }
  const bands: Band[] = []
  const add = (index: number, make: (size: number, base: Rect) => Rect, grip: Band["grip"]) => {
    if (Math.abs(from[index]! - to[index]!) < 0.5) return
    bands.push({ from: make(from[index]!, bases.from), to: make(to[index]!, bases.to), grip })
  }
  const midX = (rect: Rect) => rect.x + rect.width / 2
  const midY = (rect: Rect) => rect.y + rect.height / 2
  const endX = (base: Rect) => base.x + base.width
  const endY = (base: Rect) => base.y + base.height
  // Padding grows inward from the edge, margin outward from it.
  add(
    0,
    (size, base) => ({
      x: base.x,
      y: outer ? base.y - size : base.y,
      width: base.width,
      height: size,
    }),
    (rect) => [midX(rect), outer ? rect.y : rect.y + rect.height],
  )
  add(
    1,
    (size, base) => ({
      x: outer ? endX(base) : endX(base) - size,
      y: base.y,
      width: size,
      height: base.height,
    }),
    (rect) => [outer ? rect.x + rect.width : rect.x, midY(rect)],
  )
  add(
    2,
    (size, base) => ({
      x: base.x,
      y: outer ? endY(base) : endY(base) - size,
      width: base.width,
      height: size,
    }),
    (rect) => [midX(rect), outer ? rect.y + rect.height : rect.y],
  )
  add(
    3,
    (size, base) => ({
      x: outer ? base.x - size : base.x,
      y: base.y,
      width: size,
      height: base.height,
    }),
    (rect) => [outer ? rect.x : rect.x + rect.width, midY(rect)],
  )
  return bands
}

const MAX_GAPS = 6

type Gap = { rect: Rect; grip: Band["grip"] }

/** The space between each child and the one before it, for a gap of the given size. */
function gapsOf(target: Element, gap: string): (Gap | null)[] {
  const [row, column = row] = gap.split(/\s+/).map(px) as [number, number?]
  const boxes = [...target.children]
    .map((child) => child.getBoundingClientRect())
    .filter((box) => box.width > 0 && box.height > 0)
  return boxes.slice(1).map((b, i) => {
    const a = boxes[i]!
    const top = Math.min(a.top, b.top)
    const left = Math.min(a.left, b.left)
    if (b.left >= a.right - 1) {
      const middle = (a.right + b.left) / 2
      const height = Math.max(a.bottom, b.bottom) - top
      return {
        rect: { x: middle - column / 2, y: top, width: column, height },
        grip: (rect) => [rect.x + rect.width, rect.y + rect.height / 2],
      }
    }
    if (b.top >= a.bottom - 1) {
      const middle = (a.bottom + b.top) / 2
      const width = Math.max(a.right, b.right) - left
      return {
        rect: { x: left, y: middle - row / 2, width, height: row },
        grip: (rect) => [rect.x + rect.width / 2, rect.y + rect.height],
      }
    }
    return null
  })
}

/**
 * Bands between neighboring children of a container whose gap changed. With the element in
 * its old look, each band starts where the children stood before.
 */
function gapBands(target: Element, from: string, to: string, travel?: Travel): Band[] {
  const after = gapsOf(target, to)
  const before = travel ? travel.old(() => gapsOf(target, from)) : gapsOf(target, from)
  const bands: Band[] = []
  after.forEach((gap, i) => {
    const old = before[i]
    if (gap && old && bands.length < MAX_GAPS)
      bands.push({ from: old.rect, to: gap.rect, grip: gap.grip })
  })
  return bands.filter((band) => !sameRect(band.from, band.to))
}

const sameRect = (a: Rect, b: Rect) =>
  Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5

/** Padding, margin and gap: the space itself is drawn and changes size, and so does the element. */
export async function playSpacing(
  stage: Stage,
  target: Element,
  change: TargetChange,
  clock: Clock,
  travel?: Travel,
) {
  if (change.via && travel) return playLive(stage, target, change, clock, travel)
  const box = target.getBoundingClientRect()
  // Without its old look the element stands in its new box from the start.
  const boxes = { from: travel ? startOf(target, change, travel) : box, to: box }
  const style = getComputedStyle(target)
  const bands: Band[] = []
  const padding = styleOf(change, "padding")
  const margin = styleOf(change, "margin")
  const gap = styleOf(change, "gap")
  if (padding)
    bands.push(
      ...edgeBands(boxes, sides(style.borderWidth), sides(padding.from), sides(padding.to), false),
    )
  if (margin)
    bands.push(...edgeBands(boxes, [0, 0, 0, 0], sides(margin.from), sides(margin.to), true))
  if (gap) bands.push(...gapBands(target, gap.from, gap.to, travel))
  const first = bands[0]
  if (!first) return along(playSweep(stage, target, clock), travel, clock, 250, EASE_BOTH)

  await stage.cursor.moveTo(...first.grip(first.from), REACH, clock)
  stage.selection.show(boxes.from)
  const drawn = bands.map((band) => guide(stage, "band", band.to))
  await Promise.all([
    travel?.run(clock, ACT, EASE_BOTH),
    stage.selection.moveTo(boxes.from, box, ACT, clock, EASE_BOTH),
    stage.cursor.moveTo(...first.grip(first.to), ACT, clock, EASE_BOTH),
    ...bands.map((band, i) =>
      clock.animate(drawn[i]!, [boxFrame(band.from), boxFrame(band.to)], ACT, EASE_BOTH),
    ),
  ])
  await Promise.all([
    stage.selection.fade(clock),
    ...drawn.map((band) => clock.animate(band, [{ opacity: 1 }, { opacity: 0 }], FADE, "ease-out")),
  ])
}

/**
 * A container laid out its children differently: they glide to their new places, each in a
 * thin outline.
 */
export async function playReflow(
  stage: Stage,
  target: Element,
  change: TargetChange,
  clock: Clock,
  travel?: Travel,
) {
  const reflow = actionOf(change, "reflow")
  const container = target.parentElement
  if (!reflow || !container)
    return along(playSweep(stage, target, clock), travel, clock, 250, EASE_BOTH)
  const box = container.getBoundingClientRect()
  await stage.cursor.moveTo(box.left + 12, box.top + 12, REACH, clock)
  stage.selection.show(box)
  const items = reflow.items
    .slice(0, REFLOW_MAX)
    .map(({ from, to }) => ({ from: toViewport(from), to: toViewport(to) }))
  const ghosts = items.map(({ to }) => guide(stage, "ghost", to))
  await Promise.all([
    travel?.run(clock, ACT, EASE),
    stage.cursor.press(clock),
    ...items.map(({ from, to }, i) =>
      clock.animate(ghosts[i]!, [boxFrame(from), boxFrame(to)], ACT),
    ),
  ])
  await Promise.all([
    stage.selection.fade(clock),
    ...ghosts.map((ghost) => clock.animate(ghost, [{ opacity: 1 }, { opacity: 0 }], FADE)),
  ])
}

/** Rotation, scale and skew of the four transform properties, without any translation. */
function matrixOf(joined: string): DOMMatrix | null {
  const [translate = "none", rotate = "none", scale = "none", transform = "none"] =
    joined.split(JOIN)
  try {
    const matrix = new DOMMatrix()
    if (translate !== "none" && translate.trim().split(/\s+/).length > 2) return null
    if (rotate !== "none") {
      if (!/^-?[\d.]+deg$/.test(rotate)) return null
      matrix.rotateSelf(px(rotate))
    }
    if (scale !== "none") {
      const [x = 1, y = x, z] = scale.split(/\s+/).map(Number)
      if (z !== undefined && z !== 1) return null
      matrix.scaleSelf(x, y)
    }
    if (transform !== "none") matrix.multiplySelf(new DOMMatrix(transform))
    if (!matrix.is2D) return null
    return matrix
  } catch {
    return null
  }
}

/** The element turns and scales from the old transform to the new one, and its outline with it. */
export async function playTransform(
  stage: Stage,
  target: Element,
  change: TargetChange,
  clock: Clock,
  travel?: Travel,
) {
  const action = styleOf(change, "transform")
  const from = action && matrixOf(action.from)
  const to = action && matrixOf(action.to)
  if (!from || !to || !(target instanceof HTMLElement) || target.offsetWidth === 0)
    return playResize(stage, target, change, clock, travel)
  const width = target.offsetWidth
  const height = target.offsetHeight
  const start = centerOf(startOf(target, change, travel))
  const end = centerOf(target.getBoundingClientRect())
  const css = (matrix: DOMMatrix) =>
    `matrix(${matrix.a}, ${matrix.b}, ${matrix.c}, ${matrix.d}, 0, 0)`
  // The top right corner is the handle a person would turn or pull.
  const corner = (middle: { x: number; y: number }, matrix: DOMMatrix) => {
    const point = matrix.transformPoint({ x: width / 2, y: -height / 2 })
    return [middle.x + point.x, middle.y + point.y] as const
  }
  await stage.cursor.moveTo(...corner(start, from), REACH, clock)
  stage.selection.show({ x: end.x - width / 2, y: end.y - height / 2, width, height })
  const box = stage.selection.element
  const first = `translate(${start.x - end.x}px, ${start.y - end.y}px) ${css(from)}`
  box.style.transform = first
  await stage.cursor.press(clock)
  await Promise.all([
    travel?.run(clock, ACT, EASE_BOTH),
    stage.cursor.moveTo(...corner(end, to), ACT, clock, EASE_BOTH),
    clock.animate(
      box,
      [{ transform: first }, { transform: `translate(0px, 0px) ${css(to)}` }],
      ACT,
      EASE_BOTH,
    ),
  ])
  box.style.transform = css(to)
  await stage.selection.fade(clock)
  box.style.transform = ""
}

const OLD_TEXT_STYLES = [
  "color",
  "fontWeight",
  "fontFamily",
  "fontStyle",
  "letterSpacing",
  "wordSpacing",
  "textTransform",
  "textDecorationLine",
  "textDecorationStyle",
  "textShadow",
] as const

/** The text is selected and its old look crossfades to the new one. */
export async function playRestyle(
  stage: Stage,
  target: Element,
  change: TargetChange,
  clock: Clock,
  travel?: Travel,
) {
  if (travel) return playLive(stage, target, change, clock, travel)
  const text = target.textContent ?? ""
  const old = Object.fromEntries(OLD_TEXT_STYLES.map((name) => [name, change.before.styles[name]]))
  const before = cover(target, text, old)
  const after = before && cover(target, text)
  if (!before || !after) return playSweep(stage, target, clock)
  const box = target.getBoundingClientRect()
  const { content, glyphs } = before.metrics
  const baseline = glyphs.y + glyphs.height * 0.72
  after.line.style.opacity = "0"
  before.mask.append(after.line)
  stage.proxies.append(before.mask)

  await stage.cursor.moveTo(Math.max(glyphs.x, content.x), baseline, 300, clock)
  before.old.className = "marked"
  after.old.className = "marked"
  stage.selection.show(box)
  await Promise.all([
    stage.cursor.moveTo(
      Math.min(glyphs.x + glyphs.width, content.x + content.width),
      baseline,
      130,
      clock,
    ),
    clock.wait(150),
  ])
  await Promise.all([
    clock.animate(before.line, [{ opacity: 1 }, { opacity: 0 }], 300, EASE_BOTH),
    clock.animate(after.line, [{ opacity: 0 }, { opacity: 1 }], 300, EASE_BOTH),
  ])
  before.mask.remove()
  await stage.selection.fade(clock, FADE)
}
