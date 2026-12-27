import type { Notice } from "../shared/protocol"

/**
 * How an edit of an agent ended.
 * shown: it was played or outlined while somebody could see it.
 * kept: it is offered as a missed edit.
 * elsewhere: this page was compared and looks the same, so it belongs to another one.
 * replaced: a later edit rewrote what it wrote.
 * lost: this page may have changed, and nobody can say where.
 */
export type Fate = "shown" | "kept" | "elsewhere" | "replaced" | "lost"

const STORAGE_KEY = "hotpaint:lost"
/** A page that was just entered or loaded is searched first, before anything is called lost. */
const PATIENCE = 1500

/** Makes sure that no edit of an agent ends without a word: what is lost is counted. */
export class Ledger {
  private fates = new Map<number, Fate>()
  private timer = 0

  constructor(
    private host: {
      salt: () => string
      report: (lost: number) => void
      log: (line: string) => void
    },
  ) {}

  settle(seq: number, fate: Fate) {
    const known = this.fates.get(seq)
    // What somebody saw stays seen, whatever a later look at the page finds.
    if (known === fate || known === "shown" || (known === "kept" && fate !== "shown")) return
    this.fates.set(seq, fate)
    this.host.log(`edit ${seq} ends: ${fate}`)
    this.publish()
  }

  /** It was dealt with, so there is nothing to look for when it is sent again. */
  isDone(seq: number): boolean {
    const fate = this.fates.get(seq)
    return fate !== undefined && fate !== "lost"
  }

  clear() {
    for (const [seq, fate] of this.fates) if (fate === "lost") this.fates.delete(seq)
    this.publish()
  }

  /** The bridge is there, and with it the key that tells whether what is stored is of this run. */
  restore() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") as {
        salt?: string
        lost?: number[]
      } | null
      if (saved?.salt !== this.host.salt()) return
      for (const seq of saved.lost ?? []) if (!this.fates.has(seq)) this.fates.set(seq, "lost")
      this.publish()
    } catch {
      // Without storage a reload forgets them.
    }
  }

  dispose() {
    clearTimeout(this.timer)
  }

  private publish() {
    const lost = [...this.fates].flatMap(([seq, fate]) => (fate === "lost" ? [seq] : []))
    try {
      if (lost.length === 0) sessionStorage.removeItem(STORAGE_KEY)
      else sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ salt: this.host.salt(), lost }))
    } catch {
      // Blocked or full. The count then lasts until the next load.
    }
    clearTimeout(this.timer)
    if (lost.length === 0) return this.host.report(0)
    this.timer = window.setTimeout(() => this.host.report(lost.length), PATIENCE)
  }
}

/**
 * Tells whether later edits rewrote what one wrote, and all of it: a single class name that went
 * can be one of another file.
 */
export function replacedBy(all: Notice[]): (notice: Notice) => boolean {
  const removedAt = new Map<string, number>()
  for (const { seq, removed } of all)
    for (const token of removed) removedAt.set(token, Math.max(seq, removedAt.get(token) ?? 0))
  return ({ seq, added }) =>
    added.length > 0 && added.every((token) => (removedAt.get(token) ?? 0) > seq)
}
