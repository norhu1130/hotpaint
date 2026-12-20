import { normalizeText } from "../shared/protocol"
import { foldChange } from "../runtime/diff"
import { ownText, toViewport } from "../runtime/snapshot"
import type { TargetChange } from "../runtime/types"
import { MOVE_DURATION, playMove } from "./move"
import type { Overlay, Stage } from "./root"
import { playStyle, STYLE_DURATION } from "./style"
import { Clock } from "./timing"
import { holdText, playText, textDuration } from "./typing"

/** Longest wait behind earlier edits. */
const BUDGET = 2000
const MIN_SPEED = 0.6
const HIGHLIGHT_DURATION = 700

export type Group = {
  changes: TargetChange[]
  /** Null shows an anonymous outline. */
  label: "claude" | null
  /** Outline only. Used when a full replay would rewind the page. */
  brief: boolean
  op?: string
}

type Item = {
  change: TargetChange
  label: "claude" | null
  brief: boolean
  op?: string
  /** Items of one edit share a batch and play together. */
  batch: number
}
type Running = { item: Item; controller: AbortController; endsAt: number }

function durationOf({ change, label, brief }: Item): number {
  if (brief || !label) return HIGHLIGHT_DURATION
  const kinds = new Set(change.actions.map((action) => action.kind))
  if (kinds.has("text")) return textDuration(change.after.text)
  return kinds.has("move") ? MOVE_DURATION : STYLE_DURATION
}

/**
 * Plays the targets of one edit together and separate edits one after another, never more
 * than two seconds behind.
 */
export class Player {
  private pending: Item[] = []
  private running: Running[] = []
  private draining = false
  private batches = 0
  private speed = 1
  private suggestion: { op: string; stage: Stage } | null = null
  private reduced = matchMedia("(prefers-reduced-motion: reduce)")
  resolve: (uid: string) => Element | undefined = () => undefined

  constructor(private overlay: Overlay) {
    window.addEventListener("keydown", (event) => event.key === "Escape" && this.cancel(), {
      capture: true,
      passive: true,
    })
    this.reduced.addEventListener("change", () => this.cancel())
  }

  play({ changes, label, brief, op }: Group) {
    if (changes.length === 0) return
    this.clearSuggestion()
    const batch = ++this.batches
    for (const change of changes) {
      const item: Item = { change, label, brief, op, batch }
      const index = this.pending.findIndex((other) => other.change.uid === change.uid)
      if (index >= 0) {
        const folded = foldChange(this.pending[index]!.change, change)
        this.pending.splice(index, 1)
        if (folded) this.pending.push({ ...item, change: folded })
        continue
      }
      // The running cue shows a value that is no longer true.
      for (const { item, controller } of this.running)
        if (item.change.uid === change.uid) controller.abort()
      this.pending.push(item)
    }
    this.budget()
    this.syncHolds()
    if (!this.draining) void this.drain()
  }

  private budget() {
    if (this.pending.length === 0) return
    const now = performance.now()
    const active = this.running.filter(({ controller }) => !controller.signal.aborted)
    const remaining = Math.max(0, ...active.map(({ endsAt }) => endsAt - now))
    const longest = new Map<number, number>()
    for (const item of this.pending)
      longest.set(item.batch, Math.max(longest.get(item.batch) ?? 0, durationOf(item)))
    const queued = [...longest.values()].reduce((sum, duration) => sum + duration, 0)
    this.speed = Math.min(1, Math.max(0, BUDGET - remaining) / queued)
    if (this.speed >= MIN_SPEED) return
    const latest = this.pending.at(-1)!.batch
    this.pending = this.pending
      .filter((item) => item.batch === latest)
      .map((item) => ({ ...item, brief: true }))
    this.speed = 1
    for (const { controller } of active) controller.abort()
  }

  /** Without this, waiting edits would show their result, jump back and then play. */
  private syncHolds() {
    const holds = this.pending.flatMap(({ change, label, brief }) => {
      const text = change.actions.find((action) => action.kind === "text")
      const target = this.resolve(change.uid)
      if (text?.kind !== "text" || !target || !label || brief || this.reduced.matches) return []
      if (ownText(target) !== normalizeText(text.after)) return []
      return holdText(target, text.before, text.after) ?? []
    })
    this.overlay.holds.replaceChildren(...holds)
  }

  private async drain() {
    this.draining = true
    while (this.pending.length > 0) {
      const { batch } = this.pending[0]!
      const items = this.pending.filter((item) => item.batch === batch)
      this.pending = this.pending.filter((item) => item.batch !== batch)
      const first = items.find((item) => this.resolve(item.change.uid))
      const cues = items.map((item) => this.perform(item, item === first))
      // Every cue has drawn its own cover by now, so the holds can go without a flash.
      this.syncHolds()
      await Promise.all(cues)
    }
    this.draining = false
  }

  private async perform(item: Item, named: boolean) {
    const controller = new AbortController()
    const endsAt = performance.now() + durationOf(item) * this.speed
    const running: Running = { item, controller, endsAt }
    this.running.push(running)
    const stage = this.overlay.stage(named && item.label !== null)
    // Removing on abort keeps cancellation synchronous.
    controller.signal.addEventListener("abort", () => stage.remove(), { once: true })
    try {
      await this.present(item, stage, new Clock(controller.signal, this.speed))
    } catch (error) {
      // Playback must never surface in the host page. Aborts are expected.
      if (!controller.signal.aborted) console.debug("[hotpaint] cue skipped:", error)
    } finally {
      controller.abort()
      this.running = this.running.filter((other) => other !== running)
    }
  }

  private async present({ change, label, brief }: Item, stage: Stage, clock: Clock) {
    const target = this.resolve(change.uid)
    if (!target || ownText(target) !== normalizeText(change.after.text)) return
    const box = target.getBoundingClientRect()
    const expected = toViewport(change.after.rect)
    const drifted = Math.abs(box.x - expected.x) > 2 || Math.abs(box.y - expected.y) > 2

    if (brief || !label || drifted || this.reduced.matches) {
      stage.selection.show(box)
      if (label) stage.cursor.label(box.x, box.y)
      await clock.wait(HIGHLIGHT_DURATION - 150)
      await stage.selection.fade(clock)
      return
    }
    const text = change.actions.find((action) => action.kind === "text")
    if (text?.kind === "text") await playText(stage, target, text.before, text.after, clock)
    else if (change.actions.some((action) => action.kind === "move"))
      await playMove(stage, target, change, clock)
    else await playStyle(stage, target, change, clock)
  }

  /** Tentative outline before the edit is confirmed. Never shows the pointer. */
  suggest(op: string, uid: string) {
    const target = this.resolve(uid)
    if (!target || this.draining) return
    this.clearSuggestion()
    const stage = this.overlay.stage(false)
    this.suggestion = { op, stage }
    if (this.reduced.matches) stage.selection.show(target.getBoundingClientRect())
    else stage.selection.suggest(target.getBoundingClientRect())
  }

  release(op: string) {
    if (this.suggestion?.op === op) this.clearSuggestion()
  }

  private clearSuggestion() {
    this.suggestion?.stage.remove()
    this.suggestion = null
  }

  cancelOperation(op: string) {
    this.release(op)
    this.pending = this.pending.filter((item) => item.op !== op)
    this.syncHolds()
    for (const { item, controller } of this.running) if (item.op === op) controller.abort()
  }

  cancel() {
    this.pending = []
    this.suggestion = null
    for (const { controller } of this.running) controller.abort()
    this.overlay.clear()
  }
}
