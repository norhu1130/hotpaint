import { toViewport } from "../runtime/snapshot"
import { JOIN, type Rect, type StyleName, type TargetChange } from "../runtime/types"
import { measureText } from "./facsimile"
import { place, type Stage } from "./root"
import type { Clock } from "./timing"
import { cover } from "./typing"

const EASE_BOTH = "ease-in-out"
const center = (rect: Rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
const px = (value: string | undefined) => Number.parseFloat(value ?? "") || 0

const frame = (rect: Rect): Keyframe => ({
  left: `${rect.x}px`,
  top: `${rect.y}px`,
  width: `${rect.width}px`,
  height: `${rect.height}px`,
})

function guide(stage: Stage, className: string, rect: Rect): HTMLElement {
  const element = document.createElement("div")
  element.className = className
  place(element, rect)
  stage.guides.append(element)
  return element
}

const styleOf = (change: TargetChange, property: StyleName) => {
  const action = change.actions.find(
    (candidate) => candidate.kind === "style" && candidate.property === property,
  )
  return action?.kind === "style" ? action : null
}

/** The element is new: its outline grows into place. */
export async function playAppear(stage: Stage, target: Element, clock: Clock) {
  const box = target.getBoundingClientRect()
  // A block can be much wider than its text. Point at what people look at.
  const middle = center(measureText(target)?.glyphs ?? box)
  await stage.cursor.moveTo(middle.x, middle.y, 250, clock)
  stage.selection.show(box, true)
  await Promise.all([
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

/** The element is gone: a dashed outline where it was shrinks away. No pointer travels. */
export async function playLeave(stage: Stage, rect: Rect, clock: Clock, still: boolean) {
  stage.selection.show(rect, false, true)
  stage.cursor.label(rect.x, rect.y)
  await clock.wait(still ? 550 : 250)
  await clock.animate(
    stage.selection.element,
    [
      { transform: "scale(1)", opacity: 1 },
      { transform: still ? "scale(1)" : "scale(.96)", opacity: 0 },
    ],
    still ? 150 : 300,
    "ease-out",
  )
}

/** The page itself changed: a frame inside the viewport edge, never a fill. */
export async function playPage(stage: Stage, clock: Clock) {
  const edge = guide(stage, "frame", { x: 0, y: 0, width: innerWidth, height: innerHeight })
  stage.cursor.label(16, 44)
  await clock.animate(edge, [{ opacity: 0 }, { opacity: 1 }], 150)
  await clock.wait(400)
  await clock.animate(edge, [{ opacity: 1 }, { opacity: 0 }], 150, "ease-out")
}

/** Shows where a change is without pretending to know the old look. */
export async function playSweep(stage: Stage, target: Element, clock: Clock) {
  const box = target.getBoundingClientRect()
  const y = box.top + box.height / 2
  await stage.cursor.moveTo(box.left, y, 250, clock)
  stage.selection.show(box)
  const line = { x: box.left, y: box.top, width: 2, height: box.height }
  const trail = guide(stage, "trail", { ...line, width: 0 })
  const scan = guide(stage, "scan", line)
  await Promise.all([
    clock.animate(
      scan,
      [{ transform: "translateX(0)" }, { transform: `translateX(${box.width - 2}px)` }],
      400,
      EASE_BOTH,
    ),
    clock.animate(trail, [{ width: "0px" }, { width: `${box.width}px` }], 400, EASE_BOTH),
    stage.cursor.moveTo(box.right, y, 400, clock, EASE_BOTH),
  ])
  scan.remove()
  trail.remove()
  await stage.selection.fade(clock)
}

/** Drag the handle on the side that moved most from the old bounds to the new ones. */
export async function playResize(stage: Stage, change: TargetChange, clock: Clock) {
  const resize = change.actions.find((action) => action.kind === "resize")
  const from = toViewport(resize?.kind === "resize" ? resize.from : change.before.rect)
  const to = toViewport(resize?.kind === "resize" ? resize.to : change.after.rect)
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
  await stage.cursor.moveTo(...handle(from), 250, clock)
  stage.selection.show(from)
  await stage.cursor.press(clock)
  await Promise.all([
    stage.cursor.moveTo(...handle(to), 400, clock),
    stage.selection.moveTo(from, to, 400, clock),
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

/** Bands for the sides of a padding (inside the border) or a margin (outside the box). */
function edgeBands(box: Rect, inset: number[], from: number[], to: number[], outer: boolean) {
  const [top, right, bottom, left] = inset as [number, number, number, number]
  const inner = {
    x: box.x + left,
    y: box.y + top,
    width: box.width - left - right,
    height: box.height - top - bottom,
  }
  const base = outer ? box : inner
  const bands: Band[] = []
  const add = (index: number, make: (size: number) => Rect, grip: Band["grip"]) => {
    if (Math.abs(from[index]! - to[index]!) < 0.5) return
    bands.push({ from: make(from[index]!), to: make(to[index]!), grip })
  }
  const midX = (rect: Rect) => rect.x + rect.width / 2
  const midY = (rect: Rect) => rect.y + rect.height / 2
  const endX = base.x + base.width
  const endY = base.y + base.height
  // Padding grows inward from the edge, margin outward from it.
  add(
    0,
    (size) => ({ x: base.x, y: outer ? base.y - size : base.y, width: base.width, height: size }),
    (rect) => [midX(rect), outer ? rect.y : rect.y + rect.height],
  )
  add(
    1,
    (size) => ({ x: outer ? endX : endX - size, y: base.y, width: size, height: base.height }),
    (rect) => [outer ? rect.x + rect.width : rect.x, midY(rect)],
  )
  add(
    2,
    (size) => ({ x: base.x, y: outer ? endY : endY - size, width: base.width, height: size }),
    (rect) => [midX(rect), outer ? rect.y + rect.height : rect.y],
  )
  add(
    3,
    (size) => ({ x: outer ? base.x - size : base.x, y: base.y, width: size, height: base.height }),
    (rect) => [outer ? rect.x : rect.x + rect.width, midY(rect)],
  )
  return bands
}

const MAX_GAPS = 6

/** Bands between neighboring children of a container whose gap changed. */
function gapBands(target: Element, from: string, to: string): Band[] {
  const [rowFrom, columnFrom = rowFrom] = from.split(/\s+/).map(px) as [number, number?]
  const [rowTo, columnTo = rowTo] = to.split(/\s+/).map(px) as [number, number?]
  const boxes = [...target.children]
    .map((child) => child.getBoundingClientRect())
    .filter((box) => box.width > 0 && box.height > 0)
  const bands: Band[] = []
  for (let i = 1; i < boxes.length && bands.length < MAX_GAPS; i++) {
    const a = boxes[i - 1]!
    const b = boxes[i]!
    const top = Math.min(a.top, b.top)
    const left = Math.min(a.left, b.left)
    if (b.left >= a.right - 1) {
      const middle = (a.right + b.left) / 2
      const make = (size: number) => ({
        x: middle - size / 2,
        y: top,
        width: size,
        height: Math.max(a.bottom, b.bottom) - top,
      })
      bands.push({
        from: make(columnFrom),
        to: make(columnTo),
        grip: (rect) => [rect.x + rect.width, rect.y + rect.height / 2],
      })
    } else if (b.top >= a.bottom - 1) {
      const middle = (a.bottom + b.top) / 2
      const make = (size: number) => ({
        x: left,
        y: middle - size / 2,
        width: Math.max(a.right, b.right) - left,
        height: size,
      })
      bands.push({
        from: make(rowFrom),
        to: make(rowTo),
        grip: (rect) => [rect.x + rect.width / 2, rect.y + rect.height],
      })
    }
  }
  return bands.filter((band) => !sameRect(band.from, band.to))
}

const sameRect = (a: Rect, b: Rect) =>
  Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5

/** Padding, margin and gap: the space itself is drawn and changes size. */
export async function playSpacing(
  stage: Stage,
  target: Element,
  change: TargetChange,
  clock: Clock,
) {
  const box = target.getBoundingClientRect()
  const style = getComputedStyle(target)
  const bands: Band[] = []
  const padding = styleOf(change, "padding")
  const margin = styleOf(change, "margin")
  const gap = styleOf(change, "gap")
  if (padding)
    bands.push(
      ...edgeBands(box, sides(style.borderWidth), sides(padding.from), sides(padding.to), false),
    )
  if (margin)
    bands.push(...edgeBands(box, [0, 0, 0, 0], sides(margin.from), sides(margin.to), true))
  if (gap) bands.push(...gapBands(target, gap.from, gap.to))
  const first = bands[0]
  if (!first) return playSweep(stage, target, clock)

  await stage.cursor.moveTo(...first.grip(first.from), 250, clock)
  stage.selection.show(box)
  const drawn = bands.map((band) => guide(stage, "band", band.to))
  await Promise.all([
    stage.cursor.moveTo(...first.grip(first.to), 400, clock, EASE_BOTH),
    ...bands.map((band, i) =>
      clock.animate(drawn[i]!, [frame(band.from), frame(band.to)], 400, EASE_BOTH),
    ),
  ])
  await Promise.all([
    stage.selection.fade(clock),
    ...drawn.map((band) => clock.animate(band, [{ opacity: 1 }, { opacity: 0 }], 150, "ease-out")),
  ])
}

/** A container laid out its children differently: thin outlines glide to the new places. */
export async function playReflow(
  stage: Stage,
  target: Element,
  change: TargetChange,
  clock: Clock,
) {
  const reflow = change.actions.find((action) => action.kind === "reflow")
  const container = target.parentElement
  if (reflow?.kind !== "reflow" || !container) return playSweep(stage, target, clock)
  const box = container.getBoundingClientRect()
  await stage.cursor.moveTo(box.left + 12, box.top + 12, 250, clock)
  stage.selection.show(box)
  const items = reflow.items.map(({ from, to }) => ({ from: toViewport(from), to: toViewport(to) }))
  const ghosts = items.map(({ to }) => guide(stage, "ghost", to))
  await Promise.all([
    stage.cursor.press(clock),
    ...items.map(({ from, to }, i) => clock.animate(ghosts[i]!, [frame(from), frame(to)], 400)),
  ])
  await Promise.all([
    stage.selection.fade(clock),
    ...ghosts.map((ghost) => clock.animate(ghost, [{ opacity: 1 }, { opacity: 0 }], 150)),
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

/** The selection box turns and scales from the old transform to the new one. */
export async function playTransform(
  stage: Stage,
  target: Element,
  change: TargetChange,
  clock: Clock,
) {
  const action = styleOf(change, "transform")
  const from = action && matrixOf(action.from)
  const to = action && matrixOf(action.to)
  if (!from || !to || !(target instanceof HTMLElement) || target.offsetWidth === 0)
    return playResize(stage, change, clock)
  const width = target.offsetWidth
  const height = target.offsetHeight
  const start = center(toViewport(change.before.rect))
  const end = center(target.getBoundingClientRect())
  const css = (matrix: DOMMatrix) =>
    `matrix(${matrix.a}, ${matrix.b}, ${matrix.c}, ${matrix.d}, 0, 0)`
  // The top right corner is the handle a person would turn or pull.
  const corner = (middle: { x: number; y: number }, matrix: DOMMatrix) => {
    const point = matrix.transformPoint({ x: width / 2, y: -height / 2 })
    return [middle.x + point.x, middle.y + point.y] as const
  }
  await stage.cursor.moveTo(...corner(start, from), 250, clock)
  stage.selection.show({ x: end.x - width / 2, y: end.y - height / 2, width, height })
  const box = stage.selection.element
  const first = `translate(${start.x - end.x}px, ${start.y - end.y}px) ${css(from)}`
  box.style.transform = first
  await stage.cursor.press(clock)
  await Promise.all([
    stage.cursor.moveTo(...corner(end, to), 400, clock, EASE_BOTH),
    clock.animate(
      box,
      [{ transform: first }, { transform: `translate(0px, 0px) ${css(to)}` }],
      400,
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
) {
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
  await stage.selection.fade(clock, 150)
}
