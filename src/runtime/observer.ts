import { MAX_SPAN, type EventV1 } from "../shared/protocol"
import type { Player } from "../overlay/queue"
import { Correlator, MAX_FOCAL, isCounter, LATE_WINDOW, RENDER_WINDOW } from "./correlator"
import { diffFrames, foldChange } from "./diff"
import { Restless } from "./noise"
import { hasFiniteAnimation, isExcluded, Registry } from "./snapshot"
import type { Frame, TargetChange } from "./types"

const QUIET = 120
const MAX_QUIET = 600
const MAX_SETTLE = 1500
const SAMPLES = [150, 450, 900, 1800, 3200]
const USER_WINDOW = 500
const USER_DOUBT = 1500
const NAVIGATION_WINDOW = 1000
const RING = 8
/** Past this age, replaying an edit would visibly rewind a page the user has already read. */
const REWIND_LIMIT = 600

/** A number that stood still this long is content, not a running counter. */
const STEADY = 3000

type Revision = { at: number; changes: TargetChange[]; counters: Set<string> }

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

/** Watches the page, turns settled differences into changes and hands them to the player. */
export class Observer {
  private registry = new Registry(() => this.invalidate("layout"))
  private correlator = new Correlator()
  private stable: Frame = new Map()
  private ring: Revision[] = []
  private revision = 0
  private ready = false
  private disposed = false
  private settling = false
  /** A real DOM or stylesheet mutation is waiting to be settled. */
  private dirty = false
  private structureChanged = true
  private firstMutation = 0
  private lastMutation = 0
  private measuredAt = 0
  private rebaseline = false
  private quietTimer = 0
  private expiryTimer = 0
  private sampleTimers = new Set<number>()
  private userAt = -Infinity
  /** Edits of Claude that completed while the tab could not be seen. */
  private missed = 0
  private returning = false
  private suppressUntil = 0
  private restless = new Restless()
  private textSince = new Map<string, { text: string; at: number }>()
  private url = location.pathname + location.search
  private listeners = new AbortController()
  private mutations = new MutationObserver((records) => this.onMutations(records))

  /** With a live bridge, changes without an operation stay silent. */
  connected = false

  constructor(private player: Player) {
    player.resolve = (uid) => this.registry.node(uid)
  }

  async start() {
    this.listen()
    this.mutations.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class", "style", "href", "src", "disabled", "hidden"],
    })
    this.reset()
  }

  dispose() {
    this.disposed = true
    this.listeners.abort()
    this.mutations.disconnect()
    this.registry.dispose()
    this.correlator.reset()
    clearTimeout(this.quietTimer)
    clearTimeout(this.expiryTimer)
    this.clearSamples()
    this.player.cancel()
  }

  receive(event: EventV1) {
    if (document.visibilityState !== "visible") {
      // Nothing can be shown now. What changed is shown when the tab is looked at again.
      if (event.phase === "complete") this.missed++
      return
    }
    const now = performance.now()
    const transition = this.correlator.receive(event, now)
    if (!transition) return
    const { type, op } = transition
    if (type === "failed") {
      this.player.cancelOperation(op.key)
      if (this.correlator.operations.length === 0) this.clearSamples()
    } else if (type === "prepared") {
      // Absorb unrelated drift so the before state is the one the edit starts from.
      if (this.ready && !this.dirty && !this.settling) this.baseline()
      if (op.hint) this.suggest(op.key, op.hint)
    } else {
      this.claim()
      for (const delay of SAMPLES) {
        const timer = window.setTimeout(() => {
          this.sampleTimers.delete(timer)
          if (this.correlator.operations.some((pending) => pending.completed))
            this.invalidate("sample")
        }, delay)
        this.sampleTimers.add(timer)
      }
    }
    this.scheduleExpiry()
  }

  /** The bridge went away. Nothing pending may be claimed by a later run. */
  disconnect() {
    this.connected = false
    this.correlator.reset()
    this.clearSamples()
    this.player.cancel()
  }

  private clearSamples() {
    for (const timer of this.sampleTimers) clearTimeout(timer)
    this.sampleTimers.clear()
  }

  /** Cancel motion, forget the past and take the next settled state as the new baseline. */
  private reset() {
    this.player.cancel()
    this.ring = []
    this.rebaseline = true
    this.structureChanged = true
    this.schedule(QUIET)
  }

  private listen() {
    const { signal } = this.listeners
    const options = { capture: true, passive: true, signal }
    const onUser = (event: Event) => {
      if (event.target instanceof Element && event.target.closest("hotpaint-overlay")) return
      // The click that brings the window back must not erase what it came back to see.
      if (this.returning) return
      this.userAt = performance.now()
      this.suppressUntil = Math.max(this.suppressUntil, this.userAt + USER_WINDOW)
      this.reset()
    }
    for (const type of ["pointerdown", "keydown", "input", "wheel", "touchmove"])
      window.addEventListener(type, onUser, options)
    window.addEventListener("resize", onUser, options)
    window.addEventListener("scroll", onUser, options)
    window.addEventListener("pageshow", (event) => event.persisted && this.reset(), { signal })
    document.addEventListener("visibilitychange", () => this.onVisibility(), { signal })
    window.addEventListener("popstate", () => this.checkRoute(), { signal })
  }

  /**
   * The page as it was when the tab was hidden stays the baseline while Claude edits behind
   * the user's back, so that coming back shows where.
   */
  private onVisibility() {
    if (document.visibilityState !== "visible") {
      this.missed = 0
      this.player.cancel()
      return
    }
    const missed = this.missed
    this.missed = 0
    const url = location.pathname + location.search
    if (missed === 0 || !this.ready || url !== this.url) return this.reset()
    this.player.cancel()
    this.correlator.reset()
    this.ring = []
    this.returning = true
    this.structureChanged = true
    this.schedule(QUIET)
  }

  private checkRoute() {
    const url = location.pathname + location.search
    if (url === this.url) return
    this.url = url
    this.suppressUntil = performance.now() + NAVIGATION_WINDOW
    this.reset()
  }

  private onMutations(records: MutationRecord[]) {
    let relevant = false
    for (const record of records) {
      const target =
        record.target instanceof Element ? record.target : (record.target.parentElement ?? null)
      if (!target) continue
      if (record.type === "childList") {
        const nodes = [...record.addedNodes, ...record.removedNodes]
        if (nodes.every(isForeign)) continue
        if (target.closest("head")) {
          // Stylesheet swaps are how CSS edits arrive. Titles and scripts are irrelevant.
          if (!nodes.some((node) => node instanceof Element && node.matches("link,style"))) continue
          // New styles can give a plain box a background, which makes it a target.
          this.structureChanged = true
        } else {
          if (isExcluded(target)) continue
          this.structureChanged = true
        }
      } else if (target.closest("head")) {
        if (!target.matches("link,style")) continue
        this.structureChanged = true
      } else if (isExcluded(target)) continue
      else if (record.type === "attributes") this.structureChanged = true
      relevant = true
    }
    if (!relevant) return
    this.checkRoute()
    this.invalidate("dom")
  }

  private invalidate(cause: "dom" | "layout" | "sample") {
    const now = performance.now()
    if (cause === "dom") {
      if (!this.dirty) this.firstMutation = now
      this.dirty = true
      this.lastMutation = now
    } else if (cause === "layout" && !this.dirty && this.ready) {
      // Size changes without a mutation are font loads, images and the like.
      if (this.correlator.operations.length === 0) this.rebaseline = true
    }
    this.schedule(cause === "sample" ? 0 : QUIET)
  }

  private schedule(delay: number) {
    if (this.settling || this.disposed) return
    clearTimeout(this.quietTimer)
    if (this.dirty) {
      const remaining = this.firstMutation + MAX_QUIET - performance.now()
      delay = Math.max(0, Math.min(Math.max(delay, 0), remaining))
    }
    this.quietTimer = window.setTimeout(() => void this.settle(), delay)
  }

  private async settle() {
    if (this.settling || document.visibilityState !== "visible") return
    this.settling = true
    try {
      const started = performance.now()
      let previous = this.capture()
      let next = previous
      do {
        await nextFrame()
        if (this.disposed) return
        next = this.capture()
        const still = sameFrame(previous, next) && !hasFiniteAnimation()
        previous = next
        if (still) break
      } while (performance.now() - started < MAX_SETTLE)
      this.commit(next)
    } finally {
      this.settling = false
      // Mutations that landed while measuring still need their own quiet window.
      if (this.dirty || this.rebaseline) this.schedule(QUIET)
    }
  }

  private capture(): Frame {
    if (this.structureChanged) {
      this.structureChanged = false
      this.registry.refresh()
    }
    this.measuredAt = performance.now()
    return this.registry.capture(this.revision)
  }

  private baseline() {
    this.stable = this.capture()
    this.remember(this.stable, performance.now())
  }

  private commit(frame: Frame) {
    const now = performance.now()
    const before = this.stable
    if (this.lastMutation <= this.measuredAt) this.dirty = false
    this.stable = frame
    this.revision++
    const returning = this.returning
    this.returning = false
    const silent = this.rebaseline || !this.ready || now < this.suppressUntil
    this.rebaseline = false
    if (returning && !silent) {
      this.remember(frame, now)
      const changes = diffFrames(before, frame)
      const noisy = this.restless.noisy(changes, now, true)
      const mine = changes.filter((change) => !noisy.has(change.uid))
      // The moment has passed, so this says where and does not replay.
      this.player.play({
        changes: mine.slice(0, MAX_FOCAL),
        label: mine.length <= MAX_FOCAL ? "claude" : null,
        brief: true,
      })
      return
    }
    this.ready = true
    const since = this.textSince
    this.remember(frame, now)
    if (silent) return

    let changes = diffFrames(before, frame)
    this.restless.record(changes, now)
    if (changes.length === 0) return
    // A newer change of the same element replaces the older, unpresented one.
    for (const revision of this.ring) {
      revision.changes = revision.changes.filter((older) => {
        const index = changes.findIndex((newer) => newer.uid === older.uid)
        if (index < 0) return true
        const folded = foldChange(older, changes[index]!)
        changes = changes.flatMap((change, i) => (i !== index ? [change] : folded ? [folded] : []))
        return false
      })
    }
    const counters = new Set(
      changes
        .filter((change) => isCounter(change) && now - (since.get(change.uid)?.at ?? now) < STEADY)
        .map((change) => change.uid),
    )
    this.ring.push({ at: now, changes, counters })
    if (this.ring.length > RING) this.ring.shift()
    this.claim()
  }

  /** Remember since when each visible text has been what it is. */
  private remember(frame: Frame, now: number) {
    const next: typeof this.textSince = new Map()
    for (const { uid, text } of frame.values()) {
      const known = this.textSince.get(uid)
      next.set(uid, known?.text === text ? known : { text, at: now })
    }
    this.textSince = next
  }

  /** Try to give recent changes an owner, then present what is decided. */
  private claim() {
    const now = performance.now()
    const held = this.correlator.operations.length > 0
    const fresh = held ? RENDER_WINDOW : LATE_WINDOW
    // Past the usual wait a change is kept for one reason: a command that was running all
    // along reports only when it ends. Without a bridge nothing will ever report.
    const keep = this.connected ? MAX_SPAN : fresh
    this.ring = this.ring.filter(({ at, changes }) => changes.length > 0 && now - at <= keep)
    for (const revision of this.ring) {
      const noisy = new Set([
        ...this.restless.noisy(revision.changes, now, this.connected),
        ...revision.counters,
      ])
      if (!this.connected && this.correlator.operations.length === 0) {
        // Without an operation, content that comes and goes is the app at work.
        const changes = revision.changes.filter(
          (change) => !noisy.has(change.uid) && !comesOrGoes(change),
        )
        revision.changes = []
        this.player.play({ changes: changes.slice(0, 3), label: null, brief: true })
        continue
      }
      const trusted = now - this.userAt > USER_DOUBT
      for (;;) {
        const stale = now - revision.at > fresh
        const result = this.correlator.attribute(revision.changes, trusted, noisy, (op) =>
          stale ? op.from !== undefined && op.from <= revision.at : true,
        )
        if (!result) break
        revision.changes = result.rest
        if (result.op) this.correlator.close(result.op, now)
        // Owned edits are not ticks, however quickly they follow each other.
        if (result.label)
          for (const change of result.changes) {
            this.restless.forget(change)
            const known = this.textSince.get(change.uid)
            if (known) known.at = -Infinity
          }
        this.player.play({
          changes: result.changes,
          label: result.label,
          brief: now - revision.at > REWIND_LIMIT,
          op: result.op?.key,
        })
        if (revision.changes.length === 0) break
      }
    }
    this.ring = this.ring.filter(({ changes }) => changes.length > 0)
  }

  private suggest(op: string, hint: string) {
    const matches = [...this.stable.values()].filter((snapshot) => snapshot.text === hint)
    if (matches.length === 1) this.player.suggest(op, matches[0]!.uid)
  }

  private scheduleExpiry() {
    clearTimeout(this.expiryTimer)
    const operations = this.correlator.operations
    if (operations.length === 0) return
    const next = Math.min(...operations.map((op) => op.deadline)) - performance.now()
    this.expiryTimer = window.setTimeout(
      () => {
        for (const op of this.correlator.expire(performance.now())) this.player.release(op.key)
        this.scheduleExpiry()
      },
      Math.max(0, next) + 1,
    )
  }
}

const comesOrGoes = (change: TargetChange) =>
  change.actions.every((action) => action.kind === "appear" || action.kind === "leave")

const isForeign = (node: Node) =>
  node instanceof Element &&
  node.matches("hotpaint-overlay,nextjs-portal,next-route-announcer,script")

function sameFrame(a: Frame, b: Frame): boolean {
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
