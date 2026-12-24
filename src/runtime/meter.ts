import type { Player } from "../overlay/queue"
import { RENDER_WINDOW } from "./edits"
import { sameFrame } from "./frames"
import type { StyleRules } from "./rules"
import { hasFiniteAnimation, isExcluded, type Registry } from "./snapshot"
import type { Frame } from "./types"
import { isForeign, type Witnesses } from "./witnesses"

/** The page is measured when nothing happened for this long, or at the latest after the second. */
const QUIET = 120
const MAX_QUIET = 600
/** How long a page may take to stand still before it is taken as it is. */
const MAX_SETTLE = 1500
/** The same without an edit, and the pause after it when the page would not stand still. */
const IDLE_SETTLE = 200
const IDLE_PAUSE = 1000
/** When the page is looked at after an edit, also if it reports nothing. */
const SAMPLES = [150, 450, 900, 1800, 3200]

export const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

export type MeterHost = {
  registry: Registry
  witnesses: Witnesses
  rules: StyleRules
  player: Player
  revision: () => number
  /** An edit is open, so the page is expected to change. */
  expecting: () => boolean
  /** The next frame is only compared, and not the start of something new. */
  comparing: () => boolean
  /** The next frame has to be taken as a new baseline. */
  outdated: () => boolean
  /** The document changed in a way that can be seen. Called before anything is measured. */
  mutated: () => void
  /** A size changed without a mutation. */
  drifted: () => void
  /** Called before the browser paints what changed. */
  hurry: () => void
  /** The page stands still, or would not. */
  settled: (frame: Frame) => void
}

/** Decides when to look at the page, and measures it as it is without the cues. */
export class Meter {
  /** A real DOM or stylesheet mutation is waiting to be settled. */
  dirty = false
  settling = false
  private structureChanged = true
  /** Elements whose own style was written. That concerns them alone. */
  private restyled = new Set<Element>()
  /** A page that moves all the time is measured again only then, unless there is an edit. */
  private restUntil = 0
  private firstMutation = 0
  private lastMutation = 0
  private measuredAt = 0
  private quietTimer = 0
  private sampleTimers = new Set<number>()
  private disposed = false
  private mutations = new MutationObserver((records) => this.onMutations(records))

  constructor(private host: MeterHost) {}

  start() {
    this.mutations.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      characterDataOldValue: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ["class", "style", "href", "src", "disabled", "hidden"],
    })
  }

  dispose() {
    this.disposed = true
    this.mutations.disconnect()
    clearTimeout(this.quietTimer)
    this.clearSamples()
  }

  /** Measure everything anew as soon as the page is quiet. */
  restart() {
    this.structureChanged = true
    this.schedule(QUIET)
  }

  /** Look at the page several times, also if it reports no change. */
  sample() {
    this.clearSamples()
    for (const delay of SAMPLES) {
      const timer = window.setTimeout(() => {
        this.sampleTimers.delete(timer)
        if (this.host.expecting()) this.schedule(0)
      }, delay)
      this.sampleTimers.add(timer)
    }
  }

  clearSamples() {
    for (const timer of this.sampleTimers) clearTimeout(timer)
    this.sampleTimers.clear()
  }

  /** The last frame was taken over. Mutations after it still wait. */
  accept() {
    if (this.lastMutation <= this.measuredAt) this.dirty = false
  }

  /** A size changed without a mutation, as with font loads, images and the like. */
  resized() {
    if (!this.dirty) this.host.drifted()
    this.schedule(QUIET)
  }

  capture(): Frame {
    const { registry, player, revision } = this.host
    // A cue may be holding an element in its old look. What counts is the page itself.
    const resume = player.suspend()
    try {
      const { restyled } = this
      if (this.structureChanged || [...restyled].some((element) => registry.isStale(element))) {
        this.structureChanged = false
        registry.refresh()
      }
      restyled.clear()
      this.measuredAt = performance.now()
      return registry.capture(revision())
    } finally {
      resume()
    }
  }

  private onMutations(records: MutationRecord[]) {
    let relevant = false
    for (const record of records) {
      const target =
        record.target instanceof Element ? record.target : (record.target.parentElement ?? null)
      if (!target) continue
      if (!isForeign(target) && !target.closest("hotpaint-overlay,head"))
        this.host.witnesses.note(record, target)
      if (this.heed(record, target)) relevant = true
    }
    if (!relevant) return
    this.host.mutated()
    this.measureSoon()
    const links = records.flatMap(({ type, target, addedNodes }) =>
      type === "childList" ? [...addedNodes] : [target],
    )
    for (const link of new Set(links))
      if (link instanceof HTMLLinkElement && link.relList.contains("stylesheet")) this.expect(link)
  }

  private measureSoon() {
    const now = performance.now()
    if (!this.dirty) this.firstMutation = now
    this.dirty = true
    this.lastMutation = now
    this.schedule(QUIET)
    this.host.hurry()
  }

  /** Notes what a mutation makes out of date. False when it cannot change the look of the page. */
  private heed(record: MutationRecord, target: Element): boolean {
    if (record.type === "childList") {
      const nodes = [...record.addedNodes, ...record.removedNodes]
      if (nodes.every(isForeign)) return false
      // Next.js swaps the element of a stylesheet, Vite writes new text into it.
      if (target.matches("style")) return this.heedStyles()
      if (target.closest("head")) {
        // Stylesheet swaps are how CSS edits arrive. Titles and scripts are irrelevant.
        const swapped = nodes.some((node) => node instanceof Element && node.matches("link,style"))
        return swapped && this.heedStyles()
      }
      if (isExcluded(target)) return false
      this.structureChanged = true
      return true
    }
    if (target.closest("head")) return target.matches("link,style") && this.heedStyles()
    if (isExcluded(target)) return false
    if (record.type === "attributes") {
      // A custom property reaches what is inside as well.
      const alone =
        record.attributeName === "style" && !/--/.test(target.getAttribute("style") ?? "")
      if (alone) this.restyled.add(target)
      else this.structureChanged = true
    }
    return true
  }

  /** New styles can give a plain box a background, which makes it a target. */
  private heedStyles(): true {
    this.structureChanged = true
    this.host.rules.changed = true
    return true
  }

  /**
   * A stylesheet that was asked for just now. It applies a frame before its load event, and
   * nothing in the document changes then, so every frame has to look for it.
   */
  private expect(link: HTMLLinkElement) {
    const { sheet } = link
    const until = performance.now() + RENDER_WINDOW
    const look = () => {
      if (this.disposed || !link.isConnected || performance.now() > until) return
      if (!link.sheet || link.sheet === sheet) return void requestAnimationFrame(look)
      this.heedStyles()
      this.measureSoon()
    }
    // One that came from the cache has been measured already.
    if (!sheet || link.href !== sheet.href) requestAnimationFrame(look)
  }

  private schedule(quiet: number) {
    if (this.settling || this.disposed) return
    clearTimeout(this.quietTimer)
    const now = performance.now()
    let delay = quiet
    if (this.dirty) delay = Math.max(0, Math.min(delay, this.firstMutation + MAX_QUIET - now))
    if (!this.host.expecting()) delay = Math.max(delay, this.restUntil - now)
    this.quietTimer = window.setTimeout(() => void this.settle(), delay)
  }

  private async settle() {
    if (this.settling || document.visibilityState !== "visible") return
    this.settling = true
    try {
      const started = performance.now()
      const comparing = this.host.comparing()
      let previous = this.capture()
      let next = previous
      let still = false
      do {
        await nextFrame()
        if (this.disposed) return
        next = this.capture()
        still = sameFrame(previous, next) && !hasFiniteAnimation()
        previous = next
        if (still) break
      } while (
        performance.now() - started <
        (comparing && !this.host.expecting() ? IDLE_SETTLE : MAX_SETTLE)
      )
      this.restUntil = still ? 0 : performance.now() + IDLE_PAUSE
      this.host.settled(next)
    } finally {
      this.settling = false
      // Mutations that landed while measuring still need their own quiet window.
      if (this.dirty || this.host.outdated()) this.schedule(QUIET)
    }
  }
}
