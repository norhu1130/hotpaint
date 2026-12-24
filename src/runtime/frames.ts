import type { Group } from "../overlay/queue"
import type { Pair } from "./matcher"
import type { Frame } from "./types"

/** Whether nothing that a cue could show is different between two frames. */
export function sameFrame(a: Frame, b: Frame): boolean {
  if (a.size !== b.size) return false
  for (const [uid, x] of a) {
    const y = b.get(uid)
    if (!y || x.text !== y.text) return false
    if (
      Math.abs(x.rect.x - y.rect.x) > 0.5 ||
      Math.abs(x.rect.y - y.rect.y) > 0.5 ||
      Math.abs(x.rect.width - y.rect.width) > 0.5 ||
      Math.abs(x.rect.height - y.rect.height) > 0.5
    )
      return false
    for (const name of Object.keys(x.styles) as (keyof typeof x.styles)[])
      if (x.styles[name] !== y.styles[name]) return false
  }
  return true
}

/** A cue for elements that were made anew, on those that took their place. */
export function handOver(group: Group, pairs: Pair[]): Group {
  const heirs = new Map(pairs.map(({ before, after }) => [before.uid, after]))
  const heir = (uid: string) => heirs.get(uid)?.uid ?? uid
  return {
    ...group,
    changes: group.changes.map((change) => ({
      ...change,
      uid: heir(change.uid),
      after: heirs.get(change.uid) ?? change.after,
      actions: change.actions.map((action) => ({ ...action, uid: heir(action.uid) })),
    })),
    authors: group.authors && new Map([...group.authors].map(([uid, name]) => [heir(uid), name])),
    shifts: group.shifts?.map((shift) => ({
      ...shift,
      uid: heir(shift.uid),
      ancestor: shift.ancestor && heir(shift.ancestor),
    })),
  }
}
