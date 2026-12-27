import { foldChange, styleActions } from "./diff"
import { withSteps } from "./steps"
import type { Rect, Snapshot, TargetChange } from "./types"

/** Older ones are dropped. They hold only what was measured, and only in this tab. */
const MAX_MISSED = 200

export type MissedEdit = {
  change: TargetChange
  /** The agent that made it. */
  label: string
  /** Path of the page it is on. */
  page: string
  /**
   * Nobody can have seen it: the tab was hidden, or the place was out of view. Otherwise the
   * page was in view and only untouched, and somebody may well have watched.
   */
  certain: boolean
  /** Only the place is known and not the look before, so there is nothing to replay. */
  still?: boolean
}
type MissedCount = { certain: number; unsure: number }

const has = (change: TargetChange, kind: "appear" | "leave") =>
  change.actions.some((action) => action.kind === kind)

/**
 * Two changes of one element as one, from the first look through those between to the last.
 * Null when they cancel.
 */
function join(older: TargetChange, newer: TargetChange): TargetChange | null {
  if (has(older, "leave")) return has(newer, "appear") ? null : newer
  if (!has(older, "appear")) {
    const folded = foldChange(older, newer)
    const looks = [...(older.via ?? []), older.after, ...(newer.via ?? [])]
    return folded && withSteps(folded, looks)
  }
  if (has(newer, "leave")) return null
  // Whoever was away sees something new, however often it was changed since.
  const { uid, after } = newer
  return { uid, before: after, after, actions: [{ kind: "appear", uid }] }
}

/** The same change, measured from the look that is known of its place. */
function since(before: Snapshot, { uid, after }: TargetChange): TargetChange {
  const actions = styleActions({ ...before, interaction: after.interaction }, after)
  if (before.text !== after.text)
    actions.unshift({ kind: "text", uid, before: before.text, after: after.text })
  return { uid, before, after, actions }
}

/** Edits that were made while nobody was looking, one entry for each place. */
export class Missed {
  private list: MissedEdit[] = []

  count(page: string): MissedCount {
    const here = this.list.filter((edit) => edit.page === page)
    const certain = here.filter((edit) => edit.certain).length
    return { certain, unsure: here.length - certain }
  }

  add(edit: MissedEdit) {
    this.merge(edit, true)
  }

  /** An edit that was seen. It only brings up to date what already waits for its place. */
  update(change: TargetChange) {
    this.merge({ change, label: "", page: "", certain: false }, false)
  }

  private merge(edit: MissedEdit, isNew: boolean) {
    let { change } = edit
    // A remounted element has a new uid. The change still knows the old one.
    const index = this.list.findIndex(
      ({ change: { uid } }) => uid === change.uid || uid === change.before.uid,
    )
    const known = this.list[index]
    if (!known) {
      if (isNew) this.list = [...this.list, edit].slice(-MAX_MISSED)
      return
    }
    // Only the place is known of the newer one, and what is kept says more.
    if (edit.still && !known.still && !has(known.change, "leave"))
      change = since(known.change.after, change)
    if (edit.still && change.actions.length === 0) {
      known.certain ||= edit.certain
      return
    }
    // Something that was only pointed out has no earlier look to start from.
    const joined =
      known.still && !has(change, "leave")
        ? { ...change, before: change.after, via: undefined }
        : join(known.change, change)
    const next = joined && {
      ...known,
      change: joined,
      label: edit.label || known.label,
      certain: known.certain || edit.certain,
    }
    this.list.splice(index, 1, ...(next ? [next] : []))
  }

  /** The next one on this page. Those that were surely missed come first. */
  take(page: string): MissedEdit | undefined {
    const here = this.list.filter((edit) => edit.page === page)
    const next = here.find((edit) => edit.certain) ?? here[0]
    this.list = this.list.filter((edit) => edit !== next)
    return next
  }

  clear() {
    this.list = []
  }

  /** What is worth keeping when the page is loaded again. */
  save(): MissedEdit[] {
    return this.list
  }

  restore(saved: MissedEdit[]) {
    // The uids of the page before mean other elements in this one.
    const past = (snapshot: Snapshot) => ({ ...snapshot, uid: `before-${snapshot.uid}` })
    const edits = saved.map((edit) => {
      const { uid, before, after } = edit.change
      const change = {
        ...edit.change,
        uid: `before-${uid}`,
        before: past(before),
        after: past(after),
      }
      return { ...edit, change }
    })
    this.list = [...edits, ...this.list].slice(-MAX_MISSED)
  }

  /** Tie restored edits to the elements of this page, so that later edits find them. */
  relink(page: string, find: (known: Snapshot) => string | undefined) {
    for (const { change, page: other } of this.list) {
      if (other !== page || !change.uid.startsWith("before-") || has(change, "leave")) continue
      const uid = find(change.after)
      if (!uid) continue
      change.uid = uid
      change.after = { ...change.after, uid }
    }
  }
}

/** Checked loosely: only this tab writes it, and a wrong entry finds no element. */
export const isMissedEdit = (value: unknown): value is MissedEdit => {
  const edit = value as Partial<MissedEdit> | null
  return (
    typeof edit === "object" &&
    typeof edit?.label === "string" &&
    typeof edit.page === "string" &&
    typeof edit.change?.uid === "string" &&
    typeof edit.change.before?.rect === "object" &&
    typeof edit.change.after?.rect === "object" &&
    Array.isArray(edit.change.actions) &&
    (edit.change.via === undefined || Array.isArray(edit.change.via))
  )
}

/**
 * An earlier change for the place where its element stands now. `still` says that the
 * element no longer looks as it did after the change, so a replay would show a wrong end.
 */
export function rebase(
  change: TargetChange,
  now: Snapshot,
): { change: TargetChange; still: boolean } {
  const dx = now.rect.x - change.after.rect.x
  const dy = now.rect.y - change.after.rect.y
  const moved = (rect: Rect): Rect => ({ ...rect, x: rect.x + dx, y: rect.y + dy })
  const still = change.actions.some(
    (action) =>
      (action.kind === "text" && action.after !== now.text) ||
      (action.kind === "style" &&
        action.property !== "standback" &&
        action.to !== now.styles[action.property]),
  )
  const { uid } = now
  return {
    still,
    change: {
      ...change,
      uid,
      before: { ...change.before, uid, rect: moved(change.before.rect) },
      after: now,
      actions: change.actions.map((action) => {
        if (action.kind === "move" || action.kind === "resize")
          return { ...action, uid, from: moved(action.from), to: moved(action.to) }
        if (action.kind === "reflow")
          return {
            ...action,
            uid,
            items: action.items.map((item) => ({
              ...item,
              from: moved(item.from),
              to: moved(item.to),
            })),
          }
        return { ...action, uid }
      }),
    },
  }
}
