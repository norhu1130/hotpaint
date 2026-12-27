import type { Pair } from "./matcher"
import type { Snapshot, StyleName, TargetChange, VisualAction } from "./types"

/** An element that moved less than this has not visibly moved. */
export const MOVE_THRESHOLD = 4
/** Two distances that differ by no more than this are the same one, apart from rounding. */
const TOLERANCE = 2
/** One container needs this many moved children to count as a new layout. */
const REFLOW_MIN = 4
/** When more than this many move the same way, they were all pushed by something else. */
const MAX_TOGETHER = 3
/** Changes of these re-lay out everything inside the element. */
const METRIC = new Set<StyleName>([
  "fontSize",
  "fontWeight",
  "fontFamily",
  "fontStyle",
  "letterSpacing",
  "wordSpacing",
  "lineHeight",
  "textTransform",
  "padding",
  "borderWidth",
  "gap",
])

/** One element in both frames, and how far its box went. */
export type Raw = TargetChange & { dx: number; dy: number; dw: number; dh: number }
type Move = Pick<Raw, "dx" | "dy">
type Side = "dw" | "dh"

const close = (a: number, b: number) => Math.abs(a - b) <= TOLERANCE
const sameMove = (a: Move, b: Move) => close(a.dx, b.dx) && close(a.dy, b.dy)

export function rawChange({ before, after }: Pair, actions: VisualAction[]): Raw {
  const scrolled = before.scroll.x !== after.scroll.x || before.scroll.y !== after.scroll.y
  const still = scrolled && (before.pinned || after.pinned)
  return {
    uid: after.uid,
    before,
    after,
    actions,
    dx: still ? 0 : after.rect.x - before.rect.x,
    dy: still ? 0 : after.rect.y - before.rect.y,
    dw: after.rect.width - before.rect.width,
    dh: after.rect.height - before.rect.height,
  }
}

/** The elements that are in both frames, and which of them are inside which. */
export class Tree {
  readonly all: Raw[]

  constructor(private byUid: Map<string, Raw>) {
    this.all = [...byUid.values()]
  }

  /** From the inside to the outside. */
  *ancestors(change: Raw): Generator<Raw> {
    const seen = new Set<string>()
    let uid = change.after.ancestor
    while (uid && !seen.has(uid)) {
      seen.add(uid)
      const parent = this.byUid.get(uid)
      if (!parent) return
      yield parent
      uid = parent.after.ancestor
    }
  }

  parent(change: Raw): Raw | undefined {
    return this.ancestors(change).next().value ?? undefined
  }

  isInside(change: Raw, outer: Raw): boolean {
    return [...this.ancestors(change)].includes(outer)
  }
}

export type Layout = {
  /** Elements with another size that nothing else explains. */
  resized: Set<Raw>
  /** Elements that were moved by themselves. */
  moved: Set<Raw>
  /** By their first child: containers whose children are all in new places. */
  reflows: Map<Raw, Raw[]>
}

/** Elements that came or went, which pushes others around. */
type Turnover = { removed: Snapshot[]; inserted: Snapshot[] }

/** Which sizes and places were edited, and not merely the result of something else. */
export function explainLayout(tree: Tree, turnover: Turnover): Layout {
  const structural = turnover.removed.length + turnover.inserted.length > 0
  const direct = tree.all.filter((change) => change.actions.length > 0)
  const reflowed = new Set(direct.filter(relaysOut))
  const followsText = (change: Raw) =>
    [...tree.ancestors(change)].some((parent) => reflowed.has(parent))

  const resized = tree.all.filter(
    (change) => isResized(change, tree, reflowed, structural) && !followsText(change),
  )
  const causes = [...new Set([...direct, ...resized])].filter(
    (change) => Math.abs(change.dw) >= 1 || Math.abs(change.dh) >= 1,
  )
  const movers = tree.all.filter(
    (change) =>
      hasMoved(change) &&
      !movedWithParent(change, tree) &&
      ![...tree.ancestors(change)].some((parent) => resized.includes(parent)) &&
      !followsText(change) &&
      !isPushed(change, tree, causes, structural) &&
      !madeRoom(change, turnover),
  )
  const reflows = reflowsOf(movers)
  const rearranged = new Set([...reflows.values()].flat())
  const moved = movers.filter(
    (change) => !rearranged.has(change) && isIsolated(change, movers, tree),
  )
  return { resized: new Set(resized), moved: new Set(moved), reflows }
}

/** New text or font metrics re-lay out everything inside the element. */
const relaysOut = (change: Raw) =>
  change.actions.some(
    (action) => action.kind === "text" || (action.kind === "style" && METRIC.has(action.property)),
  )

/** Width flows from parent to child, height from child to parent. */
function isResized(change: Raw, tree: Tree, reflowed: Set<Raw>, structural: boolean): boolean {
  // Siblings in a box that fits its content stretch along with the text that changed.
  const stretched = (side: Side) =>
    !reflowed.has(change) &&
    [...reflowed].some(
      (other) =>
        other.after.parentKey === change.after.parentKey && close(other[side], change[side]),
    )
  const wide =
    Math.abs(change.dw) >= MOVE_THRESHOLD &&
    !stretched("dw") &&
    ![...tree.ancestors(change)].some((parent) => Math.abs(parent.dw) >= MOVE_THRESHOLD)
  if (wide) return true
  return (
    Math.abs(change.dh) >= MOVE_THRESHOLD &&
    !structural &&
    !stretched("dh") &&
    !tree.all.some(
      (child) =>
        (Math.abs(child.dh) >= 1 || child.actions.length > 0) &&
        child !== change &&
        tree.isInside(child, change),
    )
  )
}

const hasMoved = ({ dx, dy }: Move) =>
  Math.abs(dx) >= MOVE_THRESHOLD || Math.abs(dy) >= MOVE_THRESHOLD

const movedWithParent = (change: Raw, tree: Tree) =>
  [...tree.ancestors(change)].some(
    (parent) => (parent.dx !== 0 || parent.dy !== 0) && sameMove(parent, change),
  )

const lengths = (value: string) => (value.match(/-?[\d.]+/g) ?? []).map(Number)

/** How much its margins changed, which its own width does not tell. */
function gained({ actions }: Raw): number {
  for (const action of actions)
    if (action.kind === "style" && action.property === "margin") {
      const from = lengths(action.from)
      return lengths(action.to).reduce((sum, to, i) => sum + Math.abs(to - (from[i] ?? 0)), 0)
    }
  return 0
}

/** Pushed along by something that changed size, or by inserted and removed content. */
function isPushed(change: Raw, tree: Tree, causes: Raw[], structural: boolean): boolean {
  const vertical = Math.abs(change.dx) < MOVE_THRESHOLD
  const horizontal = Math.abs(change.dy) < MOVE_THRESHOLD
  if (vertical && structural) return true
  // What gets wider by 20 pixels pushes nothing further than that.
  const reach = causes.reduce((sum, cause) => sum + Math.abs(cause.dw) + gained(cause), TOLERANCE)
  return causes.some(
    (cause) =>
      (cause === change || !tree.isInside(change, cause)) &&
      ((vertical && Math.abs(cause.dh) >= 1) ||
        (horizontal &&
          Math.abs(cause.dw) >= 1 &&
          (cause === change || Math.abs(change.dx) <= reach) &&
          reachesAcross(cause, change, tree))),
  )
}

/** The path of the box around the one that an element stands in. */
const around = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf(">")))

/**
 * Next to an element that came or went, others move aside or into another row. They are its
 * siblings, or each of them has a box of its own, as the links of a menu do.
 */
function madeRoom({ before, after }: Raw, { removed, inserted }: Turnover): boolean {
  const isBeside = (item: Snapshot, one: Snapshot) =>
    item.uid !== one.uid &&
    (item.parentKey === one.parentKey ||
      (item.tag === one.tag &&
        around(item.parentKey) !== "" &&
        around(item.parentKey) === around(one.parentKey)))
  return (
    inserted.some((item) => isBeside(item, after)) || removed.some((item) => isBeside(item, before))
  )
}

/**
 * Whether a new width gets as far as the other element. It pushes sideways only where the
 * two branches meet, and a box on the way that kept its width stops it.
 */
function reachesAcross(cause: Raw, change: Raw, tree: Tree): boolean {
  if (cause === change) return true
  const outer = new Set([change, ...tree.ancestors(change)])
  let branch = cause
  for (const parent of tree.ancestors(cause)) {
    if (outer.has(parent)) break
    branch = parent
  }
  return Math.abs(branch.dw) >= 1
}

/**
 * One shared move across many elements is layout, not a set of individual moves. Unless each
 * of them left a neighbor behind, as with a new gap in every card of a row.
 */
function isIsolated(change: Raw, movers: Raw[], tree: Tree): boolean {
  const together = movers.filter((other) => sameMove(other, change))
  const { parentKey } = change.after
  if (
    together.length <= MAX_TOGETHER &&
    together.every((other) => other.after.parentKey === parentKey)
  )
    return true
  return together.every((other) =>
    tree.all.some(
      (sibling) =>
        sibling !== other &&
        sibling.after.parentKey === other.after.parentKey &&
        sibling.dx === 0 &&
        sibling.dy === 0,
    ),
  )
}

/** Many children of one container in new places: the container was laid out differently. */
function reflowsOf(movers: Raw[]): Map<Raw, Raw[]> {
  const groups = new Map<string, Raw[]>()
  for (const change of movers) {
    const { parentKey } = change.after
    groups.set(parentKey, [...(groups.get(parentKey) ?? []), change])
  }
  const reflows = new Map<Raw, Raw[]>()
  for (const group of groups.values()) {
    if (group.length < REFLOW_MIN) continue
    // The same move elsewhere on the page means everything was pushed, not rearranged.
    const elsewhere = movers.filter((other) => !group.includes(other))
    if (elsewhere.some((other) => group.some((member) => sameMove(member, other)))) continue
    reflows.set(group[0]!, group)
  }
  return reflows
}
