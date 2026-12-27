import { isClear, px } from "./css"
import { explainLayout, MOVE_THRESHOLD, rawChange, Tree, type Layout, type Raw } from "./layout"
import { matchFrames, type Pair } from "./matcher"
import {
  actionOf,
  JOIN,
  PAGE_UID,
  SWEEP_PROPERTIES,
  type Changes,
  type Frame,
  type Rect,
  type Shift,
  type Snapshot,
  type StyleName,
  type TargetChange,
  type VisualAction,
} from "./types"

/** A cue shows this many children of a container that was laid out anew. */
export const REFLOW_MAX = 12
const INHERITED = new Set<StyleName>([
  "color",
  "fontWeight",
  "fontSize",
  "fontFamily",
  "fontStyle",
  "letterSpacing",
  "wordSpacing",
  "lineHeight",
  "textTransform",
  "textAlign",
  "textShadow",
  "sweepText",
])
/** Smallest difference that counts, in px, for values that are lists of lengths. */
const MIN_DELTA: Partial<Record<StyleName, number>> = {
  fontSize: 1,
  borderRadius: 2,
  letterSpacing: 0.5,
  wordSpacing: 0.5,
  lineHeight: 1,
  padding: 1,
  margin: 1,
  gap: 1,
  borderWidth: 0.5,
  outlineOffset: 1,
}
/** Colors in these follow the text color unless they are set. */
const FOLLOWS_COLOR = new Set<StyleName>(["borderColor", "outline", "boxShadow", "textShadow"])

/** Largest difference between two lists of lengths, or null when they are not such lists. */
function lengthDelta(from: string, to: string): number | null {
  const a = from.split(/[\s/]+/)
  const b = to.split(/[\s/]+/)
  if (![...a, ...b].every((part) => /^-?[\d.]+(px)?$/.test(part))) return null
  const at = (list: string[], i: number) => px(list[i] ?? list[i - 2] ?? list[0]!)
  let delta = 0
  for (let i = 0; i < 4; i++) delta = Math.max(delta, Math.abs(at(a, i) - at(b, i)))
  return delta
}

export function styleActions(before: Snapshot, after: Snapshot): VisualAction[] {
  // Hover, focus or press differences come from the user, not from an edit.
  if (before.interaction !== after.interaction) return []
  const actions: VisualAction[] = []
  for (const property of Object.keys(after.styles) as StyleName[]) {
    const from = before.styles[property]
    const to = after.styles[property]
    if (from === to || from === undefined || to === undefined) continue
    const least = MIN_DELTA[property]
    const delta = least === undefined ? null : lengthDelta(from, to)
    if (least !== undefined && delta !== null && delta < least) continue
    if (
      FOLLOWS_COLOR.has(property) &&
      before.styles.color !== after.styles.color &&
      from.replaceAll(before.styles.color, after.styles.color) === to
    )
      continue
    actions.push({ kind: "style", uid: after.uid, property, from, to })
  }
  return actions
}

const near = (a: Rect, b: Rect) =>
  Math.abs(a.x - b.x) <= 2 &&
  Math.abs(a.y - b.y) <= 2 &&
  Math.abs(a.width - b.width) <= 2 &&
  Math.abs(a.height - b.height) <= 2

/**
 * A remount swaps an element for an identical one. Same label means the same thing to a
 * person, wherever it is now. Without a label only the same place can tell.
 */
const replaces = (a: Snapshot, b: Snapshot) =>
  a.tag === b.tag && a.text === b.text && (a.text !== "" || near(a.rect, b.rect))

/** Counters such as "3 left" to "2 left". Too weak to be treated as an edit without a hint. */
export const onlyDigitsDiffer = (before: string, after: string) =>
  /\d/.test(before) && before.replace(/[\d.,:]+/g, "0") === after.replace(/[\d.,:]+/g, "0")

/** Compare two settled frames and keep only the changes a person would call "the edit". */
export function diffFrames(before: Frame, after: Frame): Changes {
  const { pairs, removed, inserted } = matchFrames(before, after)
  const tree = new Tree(
    new Map(pairs.map((pair) => [pair.after.uid, rawChange(pair, contentActions(pair))])),
  )
  const page = pageChange(before, after)
  dropInherited(tree, page)
  const layout = explainLayout(tree, { removed, inserted })

  const result: Changes = [
    ...(page && page.actions.length > 0 ? [page] : []),
    ...tree.all.flatMap((change) => {
      const actions = [...change.actions, ...layoutActions(change, layout)]
      const { uid, before: from, after: to } = change
      return actions.length > 0 ? [{ uid, before: from, after: to, actions }] : []
    }),
    ...repainted(before, after, removed, inserted),
    ...arrivals(before, removed, inserted),
    ...departures(after, removed, inserted),
    ...startedAnimations(before, after),
  ]
  result.sort((a, b) => rank(a) - rank(b))
  result.shifts = shiftsOf(tree.all)
  result.remade = new Set(
    pairs.flatMap(({ before: { uid: old }, after: { uid } }) => (old === uid ? [] : [old, uid])),
  )
  return result
}

/** What is different about an element itself, wherever it is. */
function contentActions({ before, after }: Pair): VisualAction[] {
  const styles = styleActions(before, after)
  if (before.text === after.text) return styles
  return [{ kind: "text", uid: after.uid, before: before.text, after: after.text }, ...styles]
}

function pageChange({ page: before }: Frame, { page: after }: Frame): TargetChange | null {
  if (!before || !after) return null
  return { uid: PAGE_UID, before, after, actions: styleActions(before, after) }
}

/** An inherited value belongs to the outermost element that changed the same way. */
function dropInherited(tree: Tree, page: TargetChange | null) {
  for (const change of tree.all) {
    const parent = tree.parent(change) ?? page
    if (!parent) continue
    change.actions = change.actions.filter(
      (action) =>
        action.kind !== "style" ||
        !INHERITED.has(action.property) ||
        parent.before.styles[action.property] !== action.from ||
        parent.after.styles[action.property] !== action.to,
    )
  }
}

function layoutActions(change: Raw, { resized, moved, reflows }: Layout): VisualAction[] {
  const { uid } = change
  const [from, to] = [change.before.rect, change.after.rect]
  const actions: VisualAction[] = []
  const group = reflows.get(change)
  if (group)
    actions.push({
      kind: "reflow",
      uid,
      items: group.map((member) => ({
        uid: member.uid,
        from: member.before.rect,
        to: member.after.rect,
      })),
    })
  else if (moved.has(change)) actions.push({ kind: "move", uid, from, to })
  // A size change that merely follows from new text is part of the text edit.
  if (resized.has(change) && !actionOf(change, "text"))
    actions.push({ kind: "resize", uid, from, to })
  return actions
}

/**
 * On the page and not in the frame: scrolled out of view, past the limit, moved by an animation
 * or a box that paints nothing.
 */
const isUnknown = (frame: Frame, item: Snapshot) =>
  frame.outside?.has(item.uid) || frame.animating?.has(item.uid) || wasPlain(frame, item)

/** Words for screen readers alone stand in a box of one pixel. A line is thin in one direction. */
const isSeen = ({ rect: { width, height } }: Snapshot) =>
  Math.min(width, height) > 0 && Math.max(width, height) > 1

function outermost(items: Snapshot[]): Snapshot[] {
  const uids = new Set(items.map((item) => item.uid))
  return items.filter((item) => !item.ancestor || !uids.has(item.ancestor))
}

/**
 * A box is followed only while it paints something. One that begins or ends to do so was there
 * all the time and got another look.
 */
function repainted(
  before: Frame,
  after: Frame,
  removed: Snapshot[],
  inserted: Snapshot[],
): TargetChange[] {
  const change = (from: Snapshot, to: Snapshot): TargetChange[] => {
    const actions = styleActions(from, to)
    return actions.length > 0 ? [{ uid: to.uid, before: from, after: to, actions }] : []
  }
  return [
    ...inserted.filter((it) => wasPlain(before, it)).flatMap((it) => change(bare(it), it)),
    ...removed.filter((it) => wasPlain(after, it)).flatMap((it) => change(it, bare(it))),
  ]
}

/** An element that got its first words is something new to look at, and does not count. */
const wasPlain = (frame: Frame, { uid, text }: Snapshot) => text === "" && frame.plain?.has(uid)

/** How a box looks that paints nothing. */
const bare = (item: Snapshot): Snapshot => ({
  ...item,
  styles: {
    ...item.styles,
    backgroundColor: "rgba(0, 0, 0, 0)",
    borderColor: "",
    borderWidth: "0px",
    boxShadow: "none",
    sweep: item.styles.sweep
      .split(JOIN)
      .map((value, i) => (SWEEP_PROPERTIES[i] === "background-image" ? "none" : value))
      .join(JOIN),
  },
})

/** Elements that are new on the page, remounted ones left out. */
function arrivals(before: Frame, removed: Snapshot[], inserted: Snapshot[]): TargetChange[] {
  const came = inserted.filter(
    (item) =>
      isSeen(item) && !isUnknown(before, item) && !removed.some((old) => replaces(old, item)),
  )
  return outermost(came).map((item) => only(item, { kind: "appear", uid: item.uid }))
}

/** Elements that are gone from the page, remounted ones left out. */
function departures(after: Frame, removed: Snapshot[], inserted: Snapshot[]): TargetChange[] {
  const went = removed.filter(
    (item) =>
      isSeen(item) && !isUnknown(after, item) && !inserted.some((fresh) => replaces(item, fresh)),
  )
  const byUid = new Map(removed.map((item) => [item.uid, item]))
  const isWithin = (item: Snapshot, outer: Snapshot) => {
    for (let uid = item.ancestor; uid; uid = byUid.get(uid)?.ancestor)
      if (uid === outer.uid) return true
    return false
  }
  return outermost(went).map((item) => {
    const inside = removed.filter((other) => isWithin(other, item))
    return only(item, { kind: "leave", uid: item.uid, rect: item.rect, inside })
  })
}

/** The page's own animation started on an element that stood still before. */
function startedAnimations(before: Frame, after: Frame): TargetChange[] {
  return [...(after.animating ?? [])].flatMap((uid) => {
    const item = before.get(uid)
    if (!item || before.animating?.has(uid)) return []
    return only(item, { kind: "style", uid, property: "standback", from: "", to: "running" })
  })
}

/** A change of an element of which only one look is known. */
const only = (item: Snapshot, action: VisualAction): TargetChange => ({
  uid: item.uid,
  before: item,
  after: item,
  actions: [action],
})

/** Everything that stands somewhere else or has another size, whatever the reason. */
function shiftsOf(all: Raw[]): Shift[] {
  return all
    .filter(({ dx, dy, dw, dh }) => [dx, dy, dw, dh].some((delta) => Math.abs(delta) >= 1))
    .map(({ uid, after, dx, dy, dw, dh }) => ({
      uid,
      ancestor: after.ancestor,
      dx,
      dy,
      dw,
      dh,
      box:
        !isClear(after.styles.backgroundColor) ||
        after.styles.borderColor !== "" ||
        (after.styles.boxShadow !== "none" && after.styles.boxShadow !== ""),
    }))
}

const ORDER = { text: 0, appear: 1, leave: 1, style: 2, reflow: 3, move: 3, resize: 4 } as const
const rank = (change: TargetChange) =>
  Math.min(...change.actions.map((action) => ORDER[action.kind]))

/** Fold a newer change of the same element into an older, not yet presented one. */
export function foldChange(older: TargetChange, newer: TargetChange): TargetChange | null {
  const before = older.before
  const after = newer.after
  const actions: VisualAction[] = []
  const kinds = new Set([...older.actions, ...newer.actions].map((action) => action.kind))
  // Coming, going and new layouts have no middle state to fold. The newest one stands.
  if (kinds.has("appear") || kinds.has("leave") || kinds.has("reflow")) return newer
  if (kinds.has("text") && before.text !== after.text)
    actions.push({ kind: "text", uid: newer.uid, before: before.text, after: after.text })
  const properties = new Set(
    [...older.actions, ...newer.actions].flatMap((a) => (a.kind === "style" ? [a.property] : [])),
  )
  for (const property of properties) {
    const from = before.styles[property]
    const to = after.styles[property]
    if (from !== to) actions.push({ kind: "style", uid: newer.uid, property, from, to })
  }
  const shifted =
    Math.abs(after.rect.x - before.rect.x) >= MOVE_THRESHOLD ||
    Math.abs(after.rect.y - before.rect.y) >= MOVE_THRESHOLD
  if (kinds.has("move") && shifted)
    actions.push({ kind: "move", uid: newer.uid, from: before.rect, to: after.rect })
  if (kinds.has("resize"))
    actions.push({ kind: "resize", uid: newer.uid, from: before.rect, to: after.rect })
  return actions.length > 0 ? { uid: newer.uid, before, after, actions } : null
}
