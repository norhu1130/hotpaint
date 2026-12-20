import { matchFrames } from "./matcher"
import type { Frame, Snapshot, StyleName, TargetChange, VisualAction } from "./types"

export const MOVE_THRESHOLD = 4
const TOLERANCE = 2
const INHERITED = new Set<StyleName>(["color", "fontWeight", "fontSize"])

const px = (value: string) => Number.parseFloat(value) || 0

function styleActions(before: Snapshot, after: Snapshot): VisualAction[] {
  // Hover, focus or press differences come from the user, not from an edit.
  if (before.interaction !== after.interaction) return []
  const actions: VisualAction[] = []
  for (const property of Object.keys(after.styles) as StyleName[]) {
    const from = before.styles[property]
    const to = after.styles[property]
    if (from === to) continue
    if (property === "fontSize" && Math.abs(px(from) - px(to)) < 1) continue
    if (property === "borderRadius" && Math.abs(px(from) - px(to)) < 2) continue
    actions.push({ kind: "style", uid: after.uid, property, from, to })
  }
  return actions
}

/** Counters such as "3 left" to "2 left". Too weak to be treated as an edit without a hint. */
export const onlyDigitsDiffer = (before: string, after: string) =>
  /\d/.test(before) && before.replace(/[\d.,:]+/g, "0") === after.replace(/[\d.,:]+/g, "0")

type Raw = TargetChange & { dx: number; dy: number; dw: number; dh: number }

/** Compare two settled frames and keep only the changes a person would call "the edit". */
export function diffFrames(before: Frame, after: Frame): TargetChange[] {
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
  for (const change of all) {
    const parent = ancestors(change).next().value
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
          action.kind === "text" ||
          (action.kind === "style" && ["fontSize", "fontWeight"].includes(action.property)),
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

  const result: TargetChange[] = []
  for (const change of all) {
    const { uid, before: a, after: b } = change
    const actions = [...change.actions]
    if (isolated.includes(change)) actions.push({ kind: "move", uid, from: a.rect, to: b.rect })
    // A size change that merely follows from new text is part of the text edit.
    if (resized.includes(change) && !actions.some((action) => action.kind === "text"))
      actions.push({ kind: "resize", uid, from: a.rect, to: b.rect })
    if (actions.length > 0) result.push({ uid, before: a, after: b, actions })
  }
  return result.sort((a, b) => rank(a) - rank(b))
}

const ORDER = { text: 0, style: 1, move: 2, resize: 3 } as const
const rank = (change: TargetChange) =>
  Math.min(...change.actions.map((action) => ORDER[action.kind]))

/** Fold a newer change of the same element into an older, not yet presented one. */
export function foldChange(older: TargetChange, newer: TargetChange): TargetChange | null {
  const before = older.before
  const after = newer.after
  const actions: VisualAction[] = []
  const kinds = new Set([...older.actions, ...newer.actions].map((action) => action.kind))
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
