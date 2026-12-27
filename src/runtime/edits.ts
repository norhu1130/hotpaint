import { fingerprint, isAgentOwner, textToken, type Notice, type Owner } from "../shared/protocol"
import type { TargetChange } from "./types"

/** How long a file change waits for the page to follow. */
export const RENDER_WINDOW = 3500
/** How long it still counts when the page then changes in the very words of the source. */
export const SLOW_WINDOW = 15_000
/** How long a page change waits for the notice of its file change. */
export const LATE_WINDOW = 1000
export const MAX_FOCAL = 6

/**
 * How well a page change is tied to an edit.
 * explained: the page changed in the very words or class names that changed in the source.
 * direct: the element itself was rewritten, not merely pushed around by another one.
 * visual: it looks different after the edit, and nothing more is known.
 */
type Level = "explained" | "direct" | "visual"
const RANK: Record<Level, number> = { visual: 0, direct: 1, explained: 2 }

export type Edit = {
  seq: number
  owner: Owner | null
  kind: Notice["kind"]
  /** Path of the page that was open when it was made. */
  page: string
  notice: Notice
  tokens: Set<string>
  added: Set<string>
  receivedAt: number
  deadline: number
  /** Best level shown for this edit so far. */
  shown?: Level
  /**
   * What was shown is the work of this very edit. Maybe, when several were made at that time and
   * the source does not tell whose it is.
   */
  own?: "surely" | "maybe"
  /** The page changed in its time and could not be compared, or nothing explained the change. */
  blind?: boolean
  /** The page changed while the edit was taken for one of the developer. */
  spent?: boolean
}

/** File changes that the page has not caught up with yet. */
export class Edits {
  private list: Edit[] = []

  add(notice: Notice, now: number, page = ""): Edit {
    const edit: Edit = {
      seq: notice.seq,
      owner: notice.owner,
      kind: notice.kind,
      page,
      notice,
      tokens: new Set([...notice.removed, ...notice.added]),
      added: new Set(notice.added),
      receivedAt: now,
      deadline: now + RENDER_WINDOW,
    }
    this.list.push(edit)
    return edit
  }

  setOwner(seq: number, owner: Owner) {
    const edit = this.list.find((candidate) => candidate.seq === seq)
    if (edit) edit.owner = owner
  }

  drop(seq: number) {
    this.list = this.list.filter((edit) => edit.seq !== seq)
  }

  get open(): Edit[] {
    return this.list
  }

  /** Remove the edits whose time is up and return them. */
  expire(now: number): Edit[] {
    const expired = this.list.filter((edit) => edit.deadline <= now)
    this.list = this.list.filter((edit) => edit.deadline > now)
    return expired
  }

  clear(): Edit[] {
    const all = this.list
    this.list = []
    return all
  }

  /** Take out the ones of which nothing was shown, to deal with them later. */
  putOff(): Edit[] {
    const waiting = this.list.filter((edit) => !edit.shown)
    this.list = this.list.filter((edit) => edit.shown)
    return waiting
  }
}

/**
 * Who made each of these changes, when several agents work at the same time: the one whose
 * edit names the change in it. For a change that nobody names, such as a number in a style
 * object, those come first whose edit is not seen in any other change, and of them the one
 * that edited last.
 */
export function authorsOf(
  changes: TargetChange[],
  edits: Edit[],
  salt: string,
  evidence: Map<string, Set<string>>,
): (change: TargetChange) => string {
  const theirs = edits.filter((edit) => isAgentOwner(edit.owner)).reverse()
  const naming = (change: TargetChange) => {
    const marks = [...(evidence.get(change.uid) ?? [])]
    for (const text of [change.before.text, change.after.text])
      if (text !== "") marks.push(fingerprint(salt, textToken(text)))
    return theirs.find((edit) => marks.some((mark) => edit.tokens.has(mark)))
  }
  const seen = new Set(changes.map(naming))
  const rest = theirs.find((edit) => !seen.has(edit)) ?? theirs[0]
  return (change) => (naming(change) ?? rest)!.owner!
}

export type Choice = {
  /** The ones to show at once. */
  changes: TargetChange[]
  /** Also those beyond the limit. */
  all: TargetChange[]
  /** Those that say the same as the source, so that nobody but the edit can have made them. */
  explained: TargetChange[]
  level: Level
  total: number
}

/**
 * Pick the changes that show what an edit did. The cause is shown and its consequences are
 * not: a heading with new text, and not the five paragraphs it pushed down.
 *
 * `evidence` holds the fingerprints of what was rewritten in each element, and an empty set
 * for an element that was rewritten in a way that has no fingerprint. `hit` tells whether a
 * changed style rule applies to an element.
 */
export function choose(
  changes: TargetChange[],
  edits: Edit[],
  salt: string,
  evidence: Map<string, Set<string>>,
  hit: (uid: string) => boolean,
  noisy: Set<string>,
): Choice | null {
  const tokens = new Set(edits.flatMap((edit) => [...edit.tokens]))
  const known = (text: string) => text !== "" && tokens.has(fingerprint(salt, textToken(text)))
  const levelOf = (change: TargetChange): Level => {
    const found = evidence.get(change.uid)
    if (known(change.before.text) || known(change.after.text)) return "explained"
    if (found && [...found].some((token) => tokens.has(token))) return "explained"
    if (hit(change.uid)) return "explained"
    const rewritten = change.actions.some(
      (action) => action.kind === "text" || action.kind === "appear" || action.kind === "leave",
    )
    return found || rewritten ? "direct" : "visual"
  }
  const levels = new Map(changes.map((change) => [change, levelOf(change)]))
  // What the page keeps changing by itself is no evidence, unless the source says the same.
  const usable = changes.filter(
    (change) => levels.get(change) === "explained" || !noisy.has(change.uid),
  )
  const best = (["explained", "direct", "visual"] as const).find((level) =>
    usable.some((change) => levels.get(change) === level),
  )
  if (!best) return null
  // An edit that already showed its cause does not also get a guess. A newer edit that has
  // shown nothing yet still gets one.
  const shown = edits.every((edit) => edit.shown !== undefined)
  if (best === "visual" && shown) return null
  // Rewritten elements are causes with or without a matching word. The rest only follows.
  const picked = usable
    .filter((change) => (best === "visual" ? true : levels.get(change) !== "visual"))
    .sort((a, b) => RANK[levels.get(b)!] - RANK[levels.get(a)!])
  return {
    changes: picked.slice(0, MAX_FOCAL),
    all: picked,
    explained: picked.filter((change) => levels.get(change) === "explained"),
    level: best,
    total: picked.length,
  }
}
