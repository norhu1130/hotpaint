import type { EventV1 } from "../shared/protocol"
import { onlyDigitsDiffer } from "./diff"
import type { TargetChange } from "./types"

/** How long an operation waits for a visible change. */
export const RENDER_WINDOW = 3500
/** How long a change waits for a late operation. */
export const LATE_WINDOW = 1000
const CLOSED_TTL = 10_000
/** A permission prompt can sit between prepare and complete for minutes. */
const DORMANT_TTL = 10 * 60_000
const MAX_PENDING = 32
export const MAX_FOCAL = 6
/** A command's edit can show a moment before the command is measured to have begun. */
const SPAN_SLACK = 500

export type Operation = {
  key: string
  source: string
  hint?: string
  completed: boolean
  deadline: number
  /** Receipt time minus the time a command ran. Changes since then can be its work. */
  from?: number
}

export type Transition = { type: "prepared" | "completed" | "failed"; op: Operation }

export type Attribution = {
  label: "claude" | null
  op?: Operation
  changes: TargetChange[]
  /** Changes that may still belong to another operation. */
  rest: TargetChange[]
}

/** Pure operation lifecycle. The caller supplies receipt time, so timers stay testable. */
export class Correlator {
  private open = new Map<string, Operation>()
  private dormant = new Map<string, { hint?: string; until: number }>()
  private closed = new Map<string, number>()

  receive(event: EventV1, now: number): Transition | null {
    this.prune(now)
    const key = `${event.run}/${event.session}/${event.op}`
    if (this.closed.has(key)) return null
    const existing = this.open.get(key)

    if (event.phase === "failed") {
      const op = existing ?? this.create(key, event, now)
      this.close(op, now)
      return { type: "failed", op }
    }
    if (event.phase === "prepare") {
      if (existing || this.dormant.has(key)) return null
      const op = this.create(key, event, now)
      return { type: "prepared", op }
    }
    if (existing?.completed) return null
    const op = existing ?? this.create(key, event, now)
    op.hint ??= event.oldTextHint ?? this.dormant.get(key)?.hint
    this.dormant.delete(key)
    op.completed = true
    if (event.spanMs !== undefined) op.from = now - event.spanMs - SPAN_SLACK
    op.deadline = now + RENDER_WINDOW
    return { type: "completed", op }
  }

  private create(key: string, event: EventV1, now: number): Operation {
    const op: Operation = {
      key,
      source: `${event.session}/${event.fileKey}`,
      hint: event.oldTextHint,
      completed: false,
      deadline: now + RENDER_WINDOW,
    }
    this.open.set(key, op)
    if (this.open.size > MAX_PENDING) this.close(this.open.values().next().value!, now)
    return op
  }

  close(op: Operation, now: number) {
    this.open.delete(op.key)
    this.closed.set(op.key, now + CLOSED_TTL)
  }

  /** Release operations that never produced a result. Returns the released ones. */
  expire(now: number): Operation[] {
    const released: Operation[] = []
    for (const op of [...this.open.values()]) {
      if (op.deadline > now) continue
      released.push(op)
      if (op.completed) this.close(op, now)
      else {
        this.open.delete(op.key)
        this.dormant.set(op.key, { hint: op.hint, until: now + DORMANT_TTL })
      }
    }
    this.prune(now)
    return released
  }

  private prune(now: number) {
    for (const [key, until] of this.closed) if (until <= now) this.closed.delete(key)
    for (const [key, { until }] of this.dormant) if (until <= now) this.dormant.delete(key)
    while (this.dormant.size > MAX_PENDING) this.dormant.delete(this.dormant.keys().next().value!)
  }

  get operations(): Operation[] {
    return [...this.open.values()]
  }

  reset() {
    this.open.clear()
    this.dormant.clear()
    this.closed.clear()
  }

  /**
   * Decide who owns a set of changes. Returns null while the answer is not known yet.
   * `trusted` is false when the user just interacted with the page. `noisy` lists elements
   * that change on their own. `covers` narrows the operations that may own them.
   */
  attribute(
    changes: TargetChange[],
    trusted: boolean,
    noisy: Set<string>,
    covers: (op: Operation) => boolean = () => true,
  ): Attribution | null {
    const done = this.operations.filter((op) => op.completed && covers(op))
    if (done.length === 0) return null

    for (const op of done) {
      if (!op.hint) continue
      const hits = changes.filter((change) => change.before.text === op.hint)
      if (hits.length === 1)
        return {
          label: "claude",
          op,
          changes: hits,
          rest: changes.filter((change) => change !== hits[0]),
        }
      if (hits.length > 1) return { label: null, op, changes: hits, rest: [] }
    }

    const plausible = changes.filter((change) => !noisy.has(change.uid))
    if (plausible.length === 0) return null
    const op = done.find((candidate) => !candidate.hint) ?? done[0]!
    const oneSource = new Set(done.map((candidate) => candidate.source)).size === 1
    const limit = op.hint ? 1 : MAX_FOCAL
    const certain = trusted && oneSource && plausible.length <= limit
    return {
      label: certain ? "claude" : null,
      op,
      changes: plausible.slice(0, MAX_FOCAL),
      rest: [],
    }
  }
}

export const isCounter = (change: TargetChange) =>
  change.actions.every(
    (action) => action.kind === "text" && onlyDigitsDiffer(action.before, action.after),
  )
