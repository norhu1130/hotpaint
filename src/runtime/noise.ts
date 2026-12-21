import type { TargetChange } from "./types"

const FAST = { count: 4, within: 10_000 }
/** A feed that advances by itself is slower than a ticker and just as little Claude's. */
const SLOW = { count: 3, within: 60_000 }
const MAX_TICKS = 8
const MAX_KEYS = 400

/**
 * What a change counts against. Added and removed elements are new nodes every time, so
 * their container stands for them, as it does for a new layout.
 */
export function noiseKeys(change: TargetChange): string[] {
  const structural = change.actions.some(
    (action) => action.kind === "appear" || action.kind === "leave" || action.kind === "reflow",
  )
  return structural ? [`in:${change.after.parentKey}`] : [change.uid]
}

/** Remembers how often each place changes, whatever the change is. */
export class Restless {
  private ticks = new Map<string, number[]>()

  /**
   * `following` says that a file was just edited. What changes then follows from the edit,
   * so it starts no rhythm: an element pushed down by five edits in a row is not a ticker.
   * A place that already has a rhythm keeps counting.
   */
  record(changes: TargetChange[], now: number, following = false) {
    for (const change of changes)
      for (const key of noiseKeys(change)) {
        const ticks = (this.ticks.get(key) ?? []).filter((at) => now - at < SLOW.within)
        if (following && ticks.length === 0) continue
        // Re-inserting keeps the most recently active places last.
        this.ticks.delete(key)
        this.ticks.set(key, [...ticks, now].slice(-MAX_TICKS))
      }
    for (const [key, ticks] of this.ticks)
      if (now - ticks.at(-1)! > SLOW.within) this.ticks.delete(key)
    while (this.ticks.size > MAX_KEYS) this.ticks.delete(this.ticks.keys().next().value!)
  }

  /**
   * uids of the changes that come from places with a rhythm of their own. `patient` also
   * counts the slow rhythm, which only makes sense when unowned changes are known not to be
   * edits: with a bridge and no operation.
   */
  noisy(changes: TargetChange[], now: number, patient: boolean): Set<string> {
    const busy = (key: string) => {
      const ticks = this.ticks.get(key) ?? []
      const count = (within: number) => ticks.filter((at) => now - at < within).length
      return count(FAST.within) >= FAST.count || (patient && count(SLOW.within) >= SLOW.count)
    }
    return new Set(
      changes.filter((change) => noiseKeys(change).some(busy)).map((change) => change.uid),
    )
  }

  /** An edit with an owner is not a rhythm, however quickly edits follow each other. */
  forget(change: TargetChange) {
    for (const key of noiseKeys(change)) this.ticks.delete(key)
  }

  clear() {
    this.ticks.clear()
  }
}
