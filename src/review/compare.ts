import { noteOf, recipeOf } from "../overlay/describe"
import { diffFrames } from "../runtime/diff"
import { MAX_FOCAL } from "../runtime/edits"
import { noiseKeys } from "../runtime/noise"
import {
  PAGE_UID,
  type Frame,
  type Snapshot,
  type TargetChange,
  type VisualAction,
} from "../runtime/types"
import { align, type Branch } from "./align"

/** Everything that was measured on one load of a page. It is plain data. */
export type Reading = {
  elements: Snapshot[]
  page: Snapshot
  outside: string[]
  animating: string[]
  outline: Branch
}

/** Changes that are played together and count as one. */
export type Step = { changes: TargetChange[]; words: string }

const MAX_WORDS = 80
const MAX_PARTS = 5

function frameOf(reading: Reading, rename: (uid: string) => string = (uid) => uid): Frame {
  const frame: Frame = new Map()
  for (const element of reading.elements) {
    const uid = rename(element.uid)
    frame.set(uid, { ...element, uid, ancestor: element.ancestor && rename(element.ancestor) })
  }
  frame.page = reading.page
  frame.outside = new Set(reading.outside.map(rename))
  frame.animating = new Set(reading.animating.map(rename))
  return frame
}

function diff(before: Reading, after: Reading) {
  const pairs = align(before.outline, after.outline)
  // The numbers of the two loads have nothing to do with each other.
  const rename = (uid: string) => (uid === PAGE_UID ? uid : (pairs.get(uid) ?? `before-${uid}`))
  return { changes: diffFrames(frameOf(before, rename), frameOf(after)), rename }
}

/**
 * What differs between two versions of a page. Each was loaded twice: what already differs
 * between two loads of the same version, such as a clock, is no change.
 */
export function compare(
  [firstBefore, before]: [Reading, Reading],
  [firstAfter, after]: [Reading, Reading],
): {
  changes: TargetChange[]
  /** How many places change by themselves. */
  restless: number
  /** The old page. Its elements have the uid of the one that took their place. */
  renamed: Pick<Reading, "outline" | "elements">
} {
  const { changes, rename } = diff(before, after)
  const noise = new Set<string>()
  for (const change of diff(firstBefore, before).changes)
    for (const key of noiseKeys(change)) noise.add(key.startsWith("in:") ? key : rename(key))
  for (const change of diff(firstAfter, after).changes)
    for (const key of noiseKeys(change)) noise.add(key)
  const kept = changes.filter((change) => !noiseKeys(change).some((key) => noise.has(key)))
  return {
    changes: kept,
    restless: changes.length - kept.length,
    renamed: {
      outline: relabel(before.outline, rename),
      elements: before.elements.map((element) => ({ ...element, uid: rename(element.uid) })),
    },
  }
}

/** The outline of the old page with the uids that its elements have in the new one. */
function relabel(branch: Branch, rename: (uid: string) => string): Branch {
  return {
    ...branch,
    uid: rename(branch.uid),
    inside: branch.inside.map((child) => relabel(child, rename)),
  }
}

const cut = (text: string) =>
  text.length > MAX_WORDS ? `${text.slice(0, MAX_WORDS - 1).trimEnd()}…` : text

/** One change in words, for the list next to the pictures. */
export function describe(change: TargetChange): string {
  const text = change.actions.find((action) => action.kind === "text")
  if (text?.kind === "text") {
    if (text.before === "") return `Text added: “${cut(text.after)}”`
    if (text.after === "") return `Text removed: “${cut(text.before)}”`
    return `“${cut(text.before)}” → “${cut(text.after)}”`
  }
  const inside = change.actions.flatMap((action) => (action.kind === "leave" ? action.inside : []))
  const own = change.after.text || inside.find((item) => item.text !== "")?.text
  const name = change.uid === PAGE_UID ? "Page" : `<${change.after.tag}>`
  const parts = [
    ...(change.actions.some((action) => action.kind === "move") ? ["moved"] : []),
    ...change.actions.flatMap((action) =>
      action.kind === "text" || action.kind === "move" ? [] : inWords(change, action),
    ),
  ]
  return `${name}${own ? ` “${cut(own)}”` : ""}: ${[...new Set(parts)].slice(0, MAX_PARTS).join(", ")}`
}

/** The note that the cue would have if this were all that changed. */
function inWords(change: TargetChange, action: VisualAction): string {
  const alone = { ...change, actions: [action] }
  return (noteOf(alone, recipeOf(alone)) ?? ["changed"])
    .map((part) => (typeof part === "string" ? part : part.color))
    .join(" ")
}

/**
 * The changes in reading order. The same change of several elements close to each other, such
 * as the padding of all cards, is one step.
 */
export function stepsOf(changes: TargetChange[], height: number): Step[] {
  const place = ({ uid, actions, after }: TargetChange) => {
    if (uid === PAGE_UID) return { x: 0, y: -1 }
    const leave = actions.find((action) => action.kind === "leave")
    return leave?.kind === "leave" ? leave.rect : after.rect
  }
  const sorted = [...changes].sort((a, b) => {
    const [p, q] = [place(a), place(b)]
    return p.y - q.y || p.x - q.x
  })
  const steps: (Step & { key: string; y: number })[] = []
  for (const change of sorted) {
    const recipe = recipeOf(change)
    const key =
      recipe === "text" ? "" : JSON.stringify([recipe, change.after.tag, noteOf(change, recipe)])
    const { y } = place(change)
    const like = steps.find(
      (step) =>
        key !== "" &&
        step.key === key &&
        step.changes.length < MAX_FOCAL &&
        y - step.y < height / 2,
    )
    if (like) like.changes.push(change)
    else steps.push({ key, y, changes: [change], words: "" })
  }
  return steps.map(({ changes: together }) => ({
    changes: together,
    words:
      describe(together[0]!) + (together.length > 1 ? ` (and ${together.length - 1} more)` : ""),
  }))
}
