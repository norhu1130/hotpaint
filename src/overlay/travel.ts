import { centerOf, isClear } from "../runtime/css"
import { endTransitions, hasPaint, OWN_ANIMATION, toViewport } from "../runtime/snapshot"
import {
  actionOf,
  JOIN,
  OPAQUE_NAMES,
  SWEEP_PROPERTIES,
  type StyleName,
  type Rect,
  type Shift,
  type TargetChange,
} from "../runtime/types"
import { recipeOf } from "./describe"
import { canCopy, canCover, isOnTop, isOpaque, measureText, surfaceOf } from "./facsimile"
import { startNow, type Clock } from "./timing"

type Part = { element: Element; frames: Keyframe[]; add?: boolean }
type Resolve = (uid: string) => Element | undefined

const PX = /^(-?[\d.e+-]+)px(?: (-?[\d.e+-]+)px)?$/

/** The name of a property in a keyframe. */
const camel = (name: string) =>
  name.replace(/^-/, "").replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase())

/** A computed `translate` moved by a distance. Values that cannot be added to stay as they are. */
function shifted(translate: string, dx: number, dy: number): string {
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return translate
  if (translate === "none") return `${dx}px ${dy}px`
  const match = PX.exec(translate)
  if (!match) return translate
  return `${Number(match[1]) + dx}px ${Number(match[2] ?? 0) + dy}px`
}

/**
 * The old look of an element as the keyframe to start from. The way to the new look is left
 * to the browser. Without its offset a single keyframe would be the one to end on.
 */
function oldLook(change: TargetChange, only?: Set<StyleName>): Keyframe {
  const frame: Record<string, string> = {}
  const opaque: readonly string[] = OPAQUE_NAMES
  for (const action of change.actions) {
    if (action.kind !== "style" || action.from === "") continue
    if (only && !only.has(action.property)) continue
    if (action.property === "sweep") {
      const [from, to] = [action.from.split(JOIN), action.to.split(JOIN)]
      SWEEP_PROPERTIES.forEach((name, i) => {
        if (from[i] !== to[i]) frame[camel(name)] = from[i] ?? ""
      })
    } else if (action.property === "transform") {
      const [translate = "", rotate = "", scale = "", transform = ""] = action.from.split(JOIN)
      // What the layout did to the element is undone outside its own transform.
      const from = centerOf(change.before.rect)
      const to = centerOf(change.after.rect)
      Object.assign(frame, {
        translate: shifted(translate, from.x - to.x, from.y - to.y),
        rotate,
        scale,
        transform,
      })
    } else if (!opaque.includes(action.property)) frame[action.property] = action.from
  }
  for (const name of Object.keys(frame)) if (frame[name] === "") delete frame[name]
  return Object.keys(frame).length > 0 ? { ...frame, offset: 0 } : {}
}

/** An element back where it was, by a distance that is added to whatever moves it already. */
const back = (element: Element, dx: number, dy: number): Part => ({
  element,
  frames: [{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }],
  add: true,
})

const look = (element: Element, change: TargetChange, only?: Set<StyleName>): Part[] => {
  const frame = oldLook(change, only)
  return Object.keys(frame).length > 0 ? [{ element, frames: [frame] }] : []
}

/** The part of the time of a step for which its look stays. */
const PAUSE = 0.4

/** The same through the looks between the old and the new one. */
function looksOf(element: Element, change: TargetChange): Part[] {
  const via = change.via ?? []
  const between = via.flatMap(({ styles }, i) => {
    const actions = change.actions.map((action) =>
      action.kind === "style" ? { ...action, from: styles[action.property] } : action,
    )
    const frame = oldLook({ ...change, actions })
    const at = (part: number) => (i + 1 + part) / (via.length + 1)
    return [
      { ...frame, offset: at(-PAUSE / 2) },
      { ...frame, offset: at(PAUSE / 2) },
    ]
  })
  return look(element, change).map((part) => ({ ...part, frames: [...part.frames, ...between] }))
}

/** Width and height as they were before they changed by this much. */
function oldSize(element: Element, dw: number, dh: number): Part[] {
  const computed = getComputedStyle(element)
  const from: Record<string, string> = {}
  const to: Record<string, string> = {}
  for (const [side, delta] of [
    ["width", dw],
    ["height", dh],
  ] as const) {
    const now = computed[side]
    if (Math.abs(delta) < 1 || !now.endsWith("px")) continue
    from[side] = `${Math.max(0, Number.parseFloat(now) - delta)}px`
    to[side] = now
  }
  return Object.keys(from).length > 0 ? [{ element, frames: [from, to] }] : []
}

/** What is painted around the words of an element. */
const PAINT = new Set<StyleName>([
  "backgroundColor",
  "borderColor",
  "borderRadius",
  "boxShadow",
  "outline",
  "sweep",
])

/**
 * The words of the element changed together with what is around them, which then keeps its old
 * look until the words are written. The words are hidden by themselves where that is possible.
 * With an icon next to them they need a patch, in the color that the element had. Null when
 * there is nothing to keep or no way to do it.
 */
export function repaint(change: TargetChange, element: Element): { patch: string | null } | null {
  const has = (test: (name: StyleName) => boolean) =>
    change.actions.some((action) => action.kind === "style" && test(action.property))
  if (!has((name) => PAINT.has(name))) return null
  if (element.childElementCount === 0) return isOnTop(element) ? { patch: null } : null
  if (has((name) => name === "sweep")) return null
  const own = change.before.styles.backgroundColor
  if (isOpaque(own)) return isOnTop(element) ? { patch: own } : null
  const patch = isClear(own) ? surfaceOf(element, false) : null
  return patch ? { patch } : null
}

/**
 * The elements that an edit painted anew beyond the number that gets a cue. They take their new
 * look together with the ones that do.
 */
export function crowdOf(changes: TargetChange[], resolve: Resolve): Travel | null {
  const parts = changes.flatMap((change) => {
    const element = resolve(change.uid)
    const painted = ["restyle", "morph", "sweep"].includes(recipeOf(change)) && keepsSize(change)
    return element && painted ? look(element, change) : []
  })
  return parts.length > 0 ? new Travel(parts) : null
}

/** Without its own size changed, so that a copy of the element fits over it. */
const keepsSize = ({ before, after, actions }: TargetChange) =>
  Math.abs(before.rect.width - after.rect.width) < 1 &&
  Math.abs(before.rect.height - after.rect.height) < 1 &&
  !actions.some((action) => action.kind === "style" && action.property === "fontSize")

/** Whether the cue of this change moves or paints a copy, and leaves the element alone. */
function showsCopy(change: TargetChange, resolve: Resolve): boolean {
  // Only the element itself can go through several looks.
  if (change.via) return false
  const element = resolve(change.uid)
  if (!element) return false
  const recipe = recipeOf(change)
  // A copy is drawn in plain colors.
  if (change.actions.some((action) => action.kind === "style" && action.property === "sweep"))
    return false
  if (recipe === "move") return canCopy(element)
  if (recipe === "restyle") return canCover(element)
  return recipe === "morph" && keepsSize(change) && canCopy(element)
}

function partsOf(change: TargetChange, resolve: Resolve): Part[] {
  const recipe = recipeOf(change)
  if (recipe === "reflow") {
    const reflow = actionOf(change, "reflow")
    if (!reflow) return []
    return reflow.items.flatMap(({ uid, from, to }) => {
      const element = resolve(uid)
      return element ? [back(element, from.x - to.x, from.y - to.y)] : []
    })
  }
  const element = resolve(change.uid)
  if (!element) return []
  const { before, after } = change
  if (recipe === "transform" || recipe === "page") return look(element, change)
  if (recipe === "appear") return [{ element, frames: [{ opacity: 0, offset: 0 }] }]
  if (recipe === "text") {
    // New text that takes more lines is uncovered as the things below it make room.
    const taller = after.rect.height - before.rect.height
    const hidden = [{ clipPath: `inset(0 0 ${taller}px 0)` }, { clipPath: "inset(0 0 0 0)" }]
    return [
      ...(repaint(change, element) ? look(element, change, PAINT) : []),
      ...(taller > 1 ? [{ element, frames: hidden }] : []),
    ]
  }
  if (recipe === "move") {
    const from = centerOf(before.rect)
    const to = centerOf(after.rect)
    return [back(element, from.x - to.x, from.y - to.y), ...look(element, change)]
  }
  if (recipe === "restyle" || recipe === "morph" || recipe === "spacing")
    return looksOf(element, change)
  if (recipe === "sweep") return look(element, change)
  if (recipe === "resize")
    return oldSize(
      element,
      after.rect.width - before.rect.width,
      after.rect.height - before.rect.height,
    )
  return []
}

/**
 * Real elements in their old look, and then on their way to the new one. The old look is an
 * animation: nothing in the document is written, and it is gone when the cue ends.
 */
export class Travel {
  private animations: Animation[] = []
  private real = false

  /** `untilCue`: only for the time before the cue, which then shows a copy. */
  constructor(
    private parts: Part[],
    readonly untilCue = false,
  ) {
    try {
      for (const { element, frames, add } of parts) {
        const animation = element.animate(frames, {
          duration: 1,
          fill: "both",
          id: OWN_ANIMATION,
          composite: add ? "add" : "replace",
        })
        // Stopped at its start, which is the old look.
        animation.pause()
        this.animations.push(animation)
      }
    } catch (error) {
      this.end()
      throw error
    }
  }

  /** The elements that are moved. */
  get elements(): Element[] {
    return this.parts.map((part) => part.element)
  }

  /** The page as it really is, for measuring, or the old look again. */
  show(real: boolean) {
    this.real = real
    if (!real) for (const element of this.elements) endTransitions(element)
    this.animations.forEach((animation, i) => {
      const effect = animation.effect
      if (effect instanceof KeyframeEffect) effect.setKeyframes(real ? [] : this.parts[i]!.frames)
    })
  }

  /** Measure something while the old look is on, whatever is shown otherwise. */
  old<T>(measure: () => T): T {
    const { real } = this
    this.show(false)
    try {
      return measure()
    } finally {
      this.show(real)
    }
  }

  async run(clock: Clock, duration: number, easing: string) {
    clock.signal.throwIfAborted()
    try {
      await Promise.all(
        this.animations.map((animation) => {
          animation.effect?.updateTiming({ duration: clock.ms(duration), easing })
          animation.play()
          startNow(animation)
          return animation.finished
        }),
      )
    } catch {
      clock.signal.throwIfAborted()
    }
  }

  end() {
    for (const animation of this.animations) animation.cancel()
  }
}

/**
 * Null when the old look of this change cannot be put back on the element. Call it while the
 * page is shown as it really is.
 */
export function travelOf(change: TargetChange, resolve: Resolve): Travel | null {
  let travel: Travel | null = null
  try {
    const parts = partsOf(change, resolve)
    if (parts.length === 0) return null
    travel = new Travel(parts, showsCopy(change, resolve))
    if (recipeOf(change) !== "resize") return travel
    // Nothing says which value gave the element its size. If width and height do not bring
    // the old size back, the element stays as it is.
    const element = parts[0]!.element
    const held = travel.old(() => element.getBoundingClientRect())
    const was = toViewport(change.before.rect)
    if (Math.abs(held.width - was.width) <= 2 && Math.abs(held.height - was.height) <= 2)
      return travel
    travel.end()
    return null
  } catch {
    travel?.end()
    return null
  }
}

export type Vector = { x: number; y: number }

/**
 * How far each element has to be moved to stand where it should. An element goes along with
 * every element around it, so only what is still missing after that is its `own`. `total`
 * is how far it stands from its place in the layout with everything around it moved too.
 * `wanted` is where an element should be, from where it is. Null just goes along.
 */
export function ownMoves(entries: { uid: string; ancestor?: string; wanted: Vector | null }[]): {
  own: Map<string, Vector>
  total: Map<string, Vector>
} {
  const byUid = new Map(entries.map((entry) => [entry.uid, entry]))
  const total = new Map<string, Vector>()
  const own = new Map<string, Vector>()
  const totalOf = (uid: string | undefined): Vector => {
    const entry = uid === undefined ? undefined : byUid.get(uid)
    if (!entry) return { x: 0, y: 0 }
    const known = total.get(entry.uid)
    if (known) return known
    // Set first, so that a loop in the ancestors ends.
    total.set(entry.uid, { x: 0, y: 0 })
    const above = totalOf(entry.ancestor)
    const sum = entry.wanted ?? above
    total.set(entry.uid, sum)
    const move = { x: sum.x - above.x, y: sum.y - above.y }
    if (Math.abs(move.x) >= 0.5 || Math.abs(move.y) >= 0.5) own.set(entry.uid, move)
    return sum
  }
  for (const entry of entries) totalOf(entry.uid)
  return { own, total }
}

/** Two measurements in a row as one, for an edit that takes the place of an earlier one. */
export function joinShifts(older: Shift[], newer: Shift[]): Shift[] {
  const joined = new Map(older.map((shift) => [shift.uid, shift]))
  for (const shift of newer) {
    const old = joined.get(shift.uid)
    if (!old) joined.set(shift.uid, shift)
    else
      joined.set(shift.uid, {
        ...shift,
        dx: old.dx + shift.dx,
        dy: old.dy + shift.dy,
        dw: old.dw + shift.dw,
        dh: old.dh + shift.dh,
      })
  }
  return [...joined.values()]
}

export type Target = {
  uid: string
  element: Element
  /**
   * `along`: the cue is drawn where the element stands and goes along with it.
   * `fixed`: the cue itself starts at the old place, so the element is not moved here.
   * `new`: there is no old place. It goes along with what is around it.
   */
  place: "along" | "fixed" | "new"
}

/** `rides` is how far the cue of a target starts from where it was measured, by uid. */
type Followers = { travel: Travel | null; rides: Map<string, Vector> }

/** How the cue of a change is placed. A held element is always followed by its cue. */
export function placeOf(change: TargetChange, held: boolean): Target["place"] {
  const recipe = recipeOf(change)
  if (recipe === "appear") return "new"
  if (held) return "along"
  return ["move", "resize", "transform", "reflow"].includes(recipe) ? "fixed" : "along"
}

/** Puts the overlay of a cue where its element stands. */
export const rideOf = (layers: Element[], { x, y }: Vector): Travel =>
  new Travel(layers.map((layer) => back(layer, x, y)))

const sameSize = (box: Rect, width: number, height: number) =>
  Math.abs(box.width - width) <= 2 && Math.abs(box.height - height) <= 2

type Entry = Omit<Shift, "ancestor"> & {
  element: Element
  target: Target | undefined
  ancestor: string | undefined
  /** Where the element is on the page as it really is. */
  real: Rect
}
type Places = Map<Element, Rect>

/** Every element that is involved in making room, with the closest one around it. */
function entriesOf(shifts: Shift[], targets: Target[], resolve: Resolve): Entry[] {
  const byElement = new Map<Element, Omit<Shift, "ancestor">>()
  for (const shift of shifts) {
    const element = resolve(shift.uid)
    if (element && element !== document.body) byElement.set(element, shift)
  }
  if (byElement.size === 0) return []
  // A target that kept its place still has to be there when something around it moves.
  for (const { uid, element } of targets)
    if (!byElement.has(element))
      byElement.set(element, { uid, dx: 0, dy: 0, dw: 0, dh: 0, box: false })
  const around = (element: Element) => {
    for (let node = element.parentElement; node; node = node.parentElement) {
      const entry = byElement.get(node)
      if (entry) return entry.uid
    }
    return undefined
  }
  const targetOf = new Map(targets.map((target) => [target.element, target]))
  return [...byElement].map(([element, shift]) => ({
    ...shift,
    element,
    target: targetOf.get(element),
    ancestor: around(element),
    real: element.getBoundingClientRect(),
  }))
}

/** Whether the boxes took their old size, and left the targets theirs. */
function boxesFit(sized: Entry[], holds: Part[], places: Places): boolean {
  const held = new Set(holds.map((part) => part.element))
  return (
    sized.every(
      ({ element, real, dw, dh }) =>
        !held.has(element) ||
        sameSize(element.getBoundingClientRect(), real.width - dw, real.height - dh),
    ) &&
    // The cue of a target is drawn for its size, so the boxes must not squeeze it. More room
    // to the right does not move words that begin at the left.
    [...places].every(([element, place]) => {
      const box = element.getBoundingClientRect()
      const roomy =
        box.width > place.width && !hasPaint(element) && measureText(element)?.align === "left"
      return sameSize(box, roomy ? box.width : place.width, place.height)
    })
  )
}

/** Its old place would be outside of a box around it that has its new size already. */
function sticksOut(entry: Entry, boxes: Entry[]): boolean {
  const { element, real } = entry
  const old = { x: real.x - entry.dx, y: real.y - entry.dy }
  const right = old.x + real.width - entry.dw
  const bottom = old.y + real.height - entry.dh
  return boxes.some((box) => {
    if (box.element === element || !box.element.contains(element)) return false
    // Compared where the box stood, because it goes back there together with its content.
    const x = box.real.x - box.dx
    const y = box.real.y - box.dy
    return (
      old.x < x - 1 ||
      old.y < y - 1 ||
      right > x + box.real.width + 1 ||
      bottom > y + box.real.height + 1
    )
  })
}

/**
 * How far each element has to go back, and from where the cues of the targets start.
 * `loose` are the boxes that could not take their old size.
 */
function wayBack(
  entries: Entry[],
  places: Places,
  loose: Entry[],
): { backs: Part[]; rides: Followers["rides"] } {
  const placed = entries.map((entry) => ({
    ...entry,
    now: entry.element.getBoundingClientRect(),
    out: !entry.target && sticksOut(entry, loose),
  }))
  const { own, total } = ownMoves(
    placed.map(({ uid, ancestor, element, target, real, dx, dy, now, out }) => {
      if (target?.place === "new" || out) return { uid, ancestor, wanted: null }
      const place = target?.place === "fixed" ? places.get(element)! : null
      const wanted = place ?? { x: real.x - dx, y: real.y - dy }
      return { uid, ancestor, wanted: { x: wanted.x - now.x, y: wanted.y - now.y } }
    }),
  )
  const rides: Followers["rides"] = new Map()
  for (const { uid, element, target, now } of placed) {
    if (!target || target.place === "fixed") continue
    const place = places.get(element)!
    const { x, y } = total.get(uid)!
    const ride = { x: now.x + x - place.x, y: now.y + y - place.y }
    if (Math.abs(ride.x) >= 0.5 || Math.abs(ride.y) >= 0.5) rides.set(target.uid, ride)
  }
  const backs = placed.flatMap(({ uid, element }) => {
    const move = own.get(uid)
    return move ? [back(element, move.x, move.y)] : []
  })
  return { backs, rides }
}

/**
 * Everything that an edit pushed aside, back where it stood, so that it can make room while
 * the cue plays: the targets themselves, what is around them, and everything else. A painted
 * box that got another size with its content takes its old size again, and the layout then
 * puts back what stands after it.
 *
 * `travels` are the old looks of the targets. Call this while the page is shown as it
 * really is.
 */
export function followersOf(
  shifts: Shift[],
  targets: Target[],
  travels: Travel[],
  resolve: Resolve,
): Followers {
  const none: Followers = { travel: null, rides: new Map() }
  const entries = entriesOf(shifts, targets, resolve)
  if (entries.length === 0) return none
  const moved = new Set(travels.flatMap((travel) => travel.elements))
  let boxes: Travel | null = null
  try {
    const sized = entries.filter((e) => e.box && !e.target && !moved.has(e.element))
    let holds = sized.flatMap((e) => oldSize(e.element, e.dw, e.dh))
    const sizes = new Set(holds.map((part) => part.element))
    for (const travel of travels) travel.show(false)
    // Where the targets stand in their old look, which is where their cues are drawn.
    const places = new Map(targets.map((t) => [t.element, t.element.getBoundingClientRect()]))
    if (holds.length > 0) {
      boxes = new Travel(holds)
      if (!boxesFit(sized, holds, places)) {
        boxes.end()
        boxes = null
        holds = []
      }
    }
    const { backs, rides } = wayBack(
      entries,
      places,
      boxes ? [] : sized.filter((entry) => sizes.has(entry.element)),
    )
    const parts = [...holds, ...backs]
    // The boxes were only held to measure. What is returned holds them again.
    boxes?.end()
    boxes = null
    return { travel: parts.length > 0 ? new Travel(parts) : null, rides }
  } catch {
    boxes?.end()
    return none
  } finally {
    for (const travel of travels) travel.show(true)
  }
}
