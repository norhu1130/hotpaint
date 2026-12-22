import { matchFrames } from "./matcher"
import {
  PAGE_UID,
  type Changes,
  type Frame,
  type Rect,
  type Shift,
  type Snapshot,
  type StyleName,
  type TargetChange,
  type VisualAction,
} from "./types"

export const MOVE_THRESHOLD = 4
const TOLERANCE = 2
/** One container needs this many moved children to count as a new layout. */
const REFLOW_MIN = 4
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

const px = (value: string) => Number.parseFloat(value) || 0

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

function styleActions(before: Snapshot, after: Snapshot): VisualAction[] {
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

const sameShift = (a: { dx: number; dy: number }, b: { dx: number; dy: number }) =>
  Math.abs(a.dx - b.dx) <= TOLERANCE && Math.abs(a.dy - b.dy) <= TOLERANCE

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

type Raw = TargetChange & { dx: number; dy: number; dw: number; dh: number }

/** Compare two settled frames and keep only the changes a person would call "the edit". */
export function diffFrames(before: Frame, after: Frame): Changes {
  const { pairs, removed, inserted } = matchFrames(before, after)
  const raw = new Map<string, Raw>()
  for (const { before: a, after: b } of pairs) {
    const scrolled = a.scroll.x !== b.scroll.x || a.scroll.y !== b.scroll.y
    const still = scrolled && (a.pinned || b.pinned)
    const change: Raw = {
      uid: b.uid,
      before: a,
      after: b,
      actions: styleActions(a, b),
      dx: still ? 0 : b.rect.x - a.rect.x,
      dy: still ? 0 : b.rect.y - a.rect.y,
      dw: b.rect.width - a.rect.width,
      dh: b.rect.height - a.rect.height,
    }
    if (a.text !== b.text && (a.text || b.text))
      change.actions.unshift({ kind: "text", uid: b.uid, before: a.text, after: b.text })
    raw.set(b.uid, change)
  }

  const ancestors = function* (change: Raw): Generator<Raw> {
    const seen = new Set<string>()
    let uid = change.after.ancestor
    while (uid && !seen.has(uid)) {
      seen.add(uid)
      const parent = raw.get(uid)
      if (!parent) return
      yield parent
      uid = parent.after.ancestor
    }
  }
  const isAncestor = (maybe: Raw, of: Raw) => [...ancestors(of)].includes(maybe)
  const all = [...raw.values()]

  // An inherited value belongs to the outermost element that changed the same way.
  const page =
    before.page && after.page
      ? { before: before.page, after: after.page, actions: styleActions(before.page, after.page) }
      : null
  for (const change of all) {
    const parent = ancestors(change).next().value ?? page
    if (!parent) continue
    change.actions = change.actions.filter(
      (action) =>
        action.kind !== "style" ||
        !INHERITED.has(action.property) ||
        parent.before.styles[action.property] !== action.from ||
        parent.after.styles[action.property] !== action.to,
    )
  }

  const direct = all.filter((change) => change.actions.length > 0)
  // New text or font metrics re-lay out everything inside the element.
  const reflowed = new Set(
    direct.filter((change) =>
      change.actions.some(
        (action) =>
          action.kind === "text" || (action.kind === "style" && METRIC.has(action.property)),
      ),
    ),
  )
  const followsText = (change: Raw) => [...ancestors(change)].some((parent) => reflowed.has(parent))
  // Siblings in a box that fits its content stretch along with the text that changed.
  const stretchedWith = (change: Raw, side: "dw" | "dh") =>
    !reflowed.has(change) &&
    [...reflowed].some(
      (other) =>
        other.after.parentKey === change.after.parentKey &&
        Math.abs(other[side] - change[side]) <= TOLERANCE,
    )
  const structural = removed.length + inserted.length > 0

  // Resizes: width flows from parent to child, height from child to parent.
  const resized: Raw[] = []
  for (const change of all) {
    const wide =
      Math.abs(change.dw) >= MOVE_THRESHOLD &&
      !stretchedWith(change, "dw") &&
      ![...ancestors(change)].some((parent) => Math.abs(parent.dw) >= MOVE_THRESHOLD)
    const tall =
      Math.abs(change.dh) >= MOVE_THRESHOLD &&
      !structural &&
      !stretchedWith(change, "dh") &&
      !all.some(
        (child) =>
          child !== change &&
          isAncestor(change, child) &&
          (Math.abs(child.dh) >= 1 || child.actions.length > 0),
      )
    if ((wide || tall) && !followsText(change)) resized.push(change)
  }
  const causes = [...new Set([...direct, ...resized])].filter(
    (change) => Math.abs(change.dw) >= 1 || Math.abs(change.dh) >= 1,
  )

  const movers = all.filter((change) => {
    const { dx, dy } = change
    if (Math.abs(dx) < MOVE_THRESHOLD && Math.abs(dy) < MOVE_THRESHOLD) return false
    const parents = [...ancestors(change)]
    if (
      parents.some(
        (parent) =>
          Math.abs(parent.dx - dx) <= TOLERANCE &&
          Math.abs(parent.dy - dy) <= TOLERANCE &&
          (parent.dx !== 0 || parent.dy !== 0),
      )
    )
      return false
    if (parents.some((parent) => resized.includes(parent)) || followsText(change)) return false
    const vertical = Math.abs(dx) < MOVE_THRESHOLD
    const horizontal = Math.abs(dy) < MOVE_THRESHOLD
    // Pushed along by something that changed size, or by inserted and removed content.
    if (vertical && structural) return false
    return !causes.some(
      (cause) =>
        (cause === change || !isAncestor(cause, change)) &&
        ((vertical && Math.abs(cause.dh) >= 1) || (horizontal && Math.abs(cause.dw) >= 1)),
    )
  })
  // One shared shift across many elements is layout, not a set of individual moves.
  const isolated = movers.filter((change) => {
    const together = movers.filter(
      (other) =>
        Math.abs(other.dx - change.dx) <= TOLERANCE && Math.abs(other.dy - change.dy) <= TOLERANCE,
    )
    return (
      together.length <= 3 &&
      together.every((other) => other.after.parentKey === change.after.parentKey)
    )
  })

  // Many children of one container in new places: the container was laid out differently.
  const groups = new Map<string, Raw[]>()
  for (const change of movers)
    groups.set(change.after.parentKey, [...(groups.get(change.after.parentKey) ?? []), change])
  const reflows = new Map<Raw, Raw[]>()
  for (const group of groups.values()) {
    if (group.length < REFLOW_MIN) continue
    // The same shift elsewhere on the page means everything was pushed, not rearranged.
    if (movers.some((other) => !group.includes(other) && group.some((m) => sameShift(m, other))))
      continue
    reflows.set(group[0]!, group)
  }
  const rearranged = new Set([...reflows.values()].flat())

  const result: Changes = []
  if (page && page.actions.length > 0)
    result.push({ uid: PAGE_UID, before: page.before, after: page.after, actions: page.actions })
  for (const change of all) {
    const { uid, before: a, after: b } = change
    const actions = [...change.actions]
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
    else if (isolated.includes(change) && !rearranged.has(change))
      actions.push({ kind: "move", uid, from: a.rect, to: b.rect })
    // A size change that merely follows from new text is part of the text edit.
    if (resized.includes(change) && !actions.some((action) => action.kind === "text"))
      actions.push({ kind: "resize", uid, from: a.rect, to: b.rect })
    if (actions.length > 0) result.push({ uid, before: a, after: b, actions })
  }

  // Elements that came or went. Scrolled, capped, animating and remounted ones do not count.
  const unknown = (frame: Frame, uid: string) =>
    frame.outside?.has(uid) === true || frame.animating?.has(uid) === true
  const came = inserted.filter(
    (item) => !unknown(before, item.uid) && !removed.some((old) => replaces(old, item)),
  )
  const went = removed.filter(
    (item) => !unknown(after, item.uid) && !inserted.some((fresh) => replaces(item, fresh)),
  )
  const outermost = (items: Snapshot[]) => {
    const uids = new Set(items.map((item) => item.uid))
    return items.filter((item) => !item.ancestor || !uids.has(item.ancestor))
  }
  for (const item of outermost(came))
    result.push({
      uid: item.uid,
      before: item,
      after: item,
      actions: [{ kind: "appear", uid: item.uid }],
    })
  const byUid = new Map(removed.map((item) => [item.uid, item]))
  const within = (item: Snapshot, outer: Snapshot) => {
    for (let uid = item.ancestor; uid; uid = byUid.get(uid)?.ancestor)
      if (uid === outer.uid) return true
    return false
  }
  for (const item of outermost(went))
    result.push({
      uid: item.uid,
      before: item,
      after: item,
      actions: [
        {
          kind: "leave",
          uid: item.uid,
          rect: item.rect,
          inside: removed.filter((other) => within(other, item)),
        },
      ],
    })
  // The page's own animation started on an element that stood still before.
  for (const uid of after.animating ?? []) {
    const item = before.get(uid)
    if (item && !before.animating?.has(uid))
      result.push({
        uid,
        before: item,
        after: item,
        actions: [{ kind: "style", uid, property: "standback", from: "", to: "running" }],
      })
  }
  result.sort((a, b) => rank(a) - rank(b))
  result.shifts = shiftsOf(all)
  return result
}

const CLEAR = /^(transparent|rgba\(0, 0, 0, 0\))$/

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
        !CLEAR.test(after.styles.backgroundColor) ||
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
