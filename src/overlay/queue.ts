import { foldChange } from "../runtime/diff"
import { ownText, skipTransitions, toViewport } from "../runtime/snapshot"
import { actionOf, type Shift, type TargetChange } from "../runtime/types"
import { normalizeText } from "../shared/protocol"
import { noteOf, recipeOf, type Recipe } from "./describe"
import { ghostOf } from "./facsimile"
import { MOVE_DURATION, playMove } from "./move"
import {
  playAppear,
  playLeave,
  playPage,
  playReflow,
  playResize,
  playRestyle,
  playSpacing,
  playSweep,
  playTransform,
} from "./recipes"
import type { Overlay, Stage } from "./root"
import { playStyle, STYLE_DURATION } from "./style"
import { EASE_BOTH, STEP, Clock } from "./timing"
import {
  crowdOf,
  followersOf,
  joinShifts,
  placeOf,
  rideOf,
  travelOf,
  type Travel,
  type Vector,
} from "./travel"
import { holdText, playText, textDuration } from "./typing"

/** Longest wait behind earlier edits, at the usual pace. */
const BUDGET = 2000
const MIN_SPEED = 0.6
const HIGHLIGHT_DURATION = 700
const RESTYLE_DURATION = 900
/** When the motion of a cue begins and how long it takes. What was pushed aside moves then. */
const MOTION: Partial<Record<Recipe, [number, number]>> = {
  // Room is made before a new element shows, and taken after a removed one has faded.
  appear: [250, 250],
  leave: [400, 300],
  text: [450, 500],
  move: [450, 500],
  resize: [400, 400],
}

export type Group = {
  changes: TargetChange[]
  /** The agent to name. Null shows an anonymous outline. */
  label: string | null
  /** The agent of single changes by uid, when several worked at the same time. */
  authors?: Map<string, string>
  /** Outline only. Used when a full replay would rewind the page. */
  brief: boolean
  /** Everything that stands somewhere else since these changes. */
  shifts?: Shift[]
  /** What the same edit changed beyond the limit. It gets no pointer. */
  crowd?: TargetChange[]
}

type Item = {
  change: TargetChange
  label: string | null
  brief: boolean
  /** Items of one edit share a batch and play together. */
  batch: number
}
type Running = { item: Item; stage: Stage; controller: AbortController; endsAt: number }

/** Room is made before anything new shows, whatever else the edit did. */
function motionOf(items: Item[]): [number, number] {
  const recipes = items.map((item) => recipeOf(item.change))
  return MOTION[recipes.includes("appear") ? "appear" : recipes[0]!] ?? [250, 400]
}

function durationOf({ change, label, brief }: Item): number {
  if (brief || !label) return HIGHLIGHT_DURATION
  const recipe = recipeOf(change)
  const steps = (change.via?.length ?? 0) * STEP
  if (recipe === "text") return textDuration(change.after.text) + steps
  if (recipe === "move") return MOVE_DURATION
  if (recipe === "restyle") return RESTYLE_DURATION
  return recipe === "leave" || recipe === "standback" ? HIGHLIGHT_DURATION : STYLE_DURATION + steps
}

type Cue = {
  stage: Stage
  target: Element
  change: TargetChange
  clock: Clock
  travel: Travel | undefined
  oldText: Player["oldText"]
}

/** The three that are left out are drawn without an element to measure, or not at all. */
const playRecipe: Record<
  Exclude<Recipe, "leave" | "page" | "standback">,
  (cue: Cue) => Promise<void>
> = {
  text: ({ stage, target, change, clock, travel, oldText }) =>
    playText(stage, target, change, clock, travel, oldText),
  appear: ({ stage, target, clock, travel }) => playAppear(stage, target, clock, travel),
  reflow: ({ stage, target, change, clock, travel }) =>
    playReflow(stage, target, change, clock, travel),
  transform: ({ stage, target, change, clock, travel }) =>
    playTransform(stage, target, change, clock, travel),
  spacing: ({ stage, target, change, clock, travel }) =>
    playSpacing(stage, target, change, clock, travel),
  move: ({ stage, target, change, clock, travel }) =>
    playMove(stage, target, change, clock, travel),
  restyle: ({ stage, target, change, clock, travel }) =>
    playRestyle(stage, target, change, clock, travel),
  resize: ({ stage, target, change, clock, travel }) =>
    playResize(stage, target, change, clock, travel),
  sweep: ({ stage, target, clock, travel }) => playSweep(stage, target, clock, travel),
  morph: ({ stage, target, change, clock, travel }) =>
    playStyle(stage, target, change, clock, travel),
}

/**
 * Plays the targets of one edit together and separate edits one after another, never more
 * than two seconds behind.
 */
export class Player {
  private pending: Item[] = []
  private running: Running[] = []
  private draining = false
  private drained: Promise<void> = Promise.resolve()
  private batches = 0
  /** How long everything takes, as the user likes it. */
  pace = 1
  /** Less than 1 when edits wait behind this one. */
  private hurry = 1
  /** Real elements kept in their old look for edits that wait for their turn. */
  private waiting = new Map<Item, Travel>()
  /** Real elements of the cues that are playing. */
  private moving = new Set<Travel>()
  /** By batch: what the edit pushed aside, first as measured and then held where it stood. */
  private shifts = new Map<number, Shift[]>()
  private followers = new Map<number, Travel[]>()
  private crowds = new Map<number, TargetChange[]>()
  /** Real words kept out of sight under the old ones, for edits that wait for their turn. */
  private veils: Travel[] = []
  /** By batch and uid: how far a cue starts from where it is measured. */
  private rides = new Map<number, Map<string, Vector>>()
  /** Batches whose shifts have been turned into followers. */
  private held = new Set<number>()
  private following: AbortController | null = null
  private playing = 0
  private measuring = 0
  private resumeTransitions = () => {}
  private reduced = matchMedia("(prefers-reduced-motion: reduce)")
  resolve: (uid: string) => Element | undefined = () => undefined
  /** Told when a cue could not be drawn. */
  dropped: () => void = () => {}
  /** The earlier value of a text node, where the page was seen to rewrite one. */
  oldText: (node: Text) => string | undefined = () => undefined

  constructor(private overlay: Overlay) {
    window.addEventListener("keydown", (event) => event.key === "Escape" && this.cancel(), {
      capture: true,
      passive: true,
    })
    this.reduced.addEventListener("change", () => this.cancel())
  }

  play({ changes, label, authors, brief, shifts, crowd }: Group) {
    if (changes.length === 0) return
    const batch = ++this.batches
    const replaced = new Set<number>()
    for (const change of changes) {
      const author = label && (authors?.get(change.uid) ?? label)
      const item: Item = { change, label: author, brief, batch }
      const index = this.pending.findIndex((other) => other.change.uid === change.uid)
      if (index >= 0) {
        const folded = foldChange(this.pending[index]!.change, change)
        replaced.add(this.pending[index]!.batch)
        this.pending.splice(index, 1)
        if (folded) this.pending.push({ ...item, change: folded })
        continue
      }
      // The running cue shows a value that is no longer true.
      for (const other of this.running)
        if (other.item.change.uid === change.uid) other.controller.abort()
      this.pending.push(item)
    }
    if (shifts && label && !brief) {
      // An edit that is shown as part of this one leaves behind what it pushed aside.
      const older = [...replaced]
        .filter((other) => !this.pending.some((item) => item.batch === other))
        .map((other) => this.shifts.get(other) ?? [])
      this.shifts.set(batch, [...older, shifts].reduce(joinShifts))
      if (crowd) this.crowds.set(batch, crowd)
    }
    this.budget()
    this.syncHolds()
    if (!this.draining) this.drained = this.drain()
  }

  /** Take back cues whose elements are gone. False when none of them plays or waits. */
  retract(uids: Set<string>): boolean {
    const running = this.running.filter(
      ({ item, controller }) => uids.has(item.change.uid) && !controller.signal.aborted,
    )
    const waiting = this.pending.filter((item) => uids.has(item.change.uid))
    if (running.length + waiting.length === 0) return false
    if (running.some(({ item }) => item.batch === this.playing)) this.following?.abort()
    for (const { controller } of running) controller.abort()
    this.pending = this.pending.filter((item) => !waiting.includes(item))
    this.syncHolds()
    return true
  }

  /** Resolves when nothing plays or waits any more. */
  async idle() {
    while (this.draining) await this.drained
  }

  private get speed() {
    return this.hurry * this.pace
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
    this.hurry = Math.min(1, Math.max(0, BUDGET - remaining / this.pace) / queued)
    if (this.hurry >= MIN_SPEED) return
    const latest = this.pending.at(-1)!.batch
    this.pending = this.pending
      .filter((item) => item.batch === latest)
      .map((item) => ({ ...item, brief: true }))
    this.hurry = 1
    for (const { controller } of active) controller.abort()
  }

  /**
   * Shows the page as it really is until the returned function is called. Whoever measures
   * the page needs this, because a cue may be holding elements in their old look.
   */
  suspend(): () => void {
    const all = () => [
      ...this.waiting.values(),
      ...this.moving,
      ...[...this.followers.values()].flat(),
      ...this.veils,
      ...this.running.flatMap(({ stage }) => stage.veils),
    ]
    if (this.measuring++ === 0) {
      for (const travel of all()) travel.show(true)
      this.resumeTransitions = skipTransitions()
    }
    let done = false
    return () => {
      if (done) return
      done = true
      if (--this.measuring > 0) return
      this.resumeTransitions()
      for (const travel of all()) travel.show(false)
    }
  }

  /** The one that the cue of an item will move as well. */
  private carried(item: Item): Travel | undefined {
    const travel = this.waiting.get(item)
    return travel?.untilCue ? undefined : travel
  }

  /** Without this, waiting edits would show their result, jump back and then play. */
  private syncHolds() {
    const resume = this.suspend()
    for (const [item, travel] of this.waiting) {
      if (this.pending.includes(item)) continue
      travel.end()
      this.waiting.delete(item)
    }
    for (const item of this.pending) {
      if (this.waiting.has(item) || item.brief || !item.label || this.reduced.matches) continue
      const travel = travelOf(item.change, this.resolve)
      if (!travel) continue
      travel.show(true)
      this.waiting.set(item, travel)
    }
    const full = (batch: number) =>
      this.pending.filter((item) => item.batch === batch && !item.brief && item.label)
    for (const batch of this.shifts.keys())
      if (batch !== this.playing && full(batch).length === 0) this.drop(batch)
    for (const [batch, shifts] of this.shifts) {
      if (this.held.has(batch) || batch === this.playing || this.reduced.matches) continue
      this.held.add(batch)
      const items = full(batch)
      const travels = items.flatMap((item) => this.carried(item) ?? [])
      const targets = items.flatMap((item) => {
        const { change } = item
        // What is gone has no element. Its uid may by now stand for another one.
        const element = recipeOf(change) === "leave" ? undefined : this.resolve(change.uid)
        if (!element || element === document.body) return []
        return [
          { uid: change.uid, element, place: placeOf(change, this.carried(item) !== undefined) },
        ]
      })
      const { travel, rides } = followersOf(shifts, targets, travels, this.resolve)
      this.rides.set(batch, rides)
      const crowd = crowdOf(this.crowds.get(batch) ?? [], this.resolve)
      const followers = [travel, crowd].filter((each) => each !== null)
      for (const each of followers) each.show(true)
      this.followers.set(batch, followers)
    }
    for (const veil of this.veils) veil.end()
    this.veils = []
    const holds = this.pending.flatMap(({ change, label, brief, batch }) => {
      const leave = actionOf(change, "leave")
      // What is gone stays in sight until its cue lets it fade.
      if (leave)
        return label && !brief && !this.reduced.matches
          ? ghostOf([change.before, ...leave.inside])
          : []
      const text = actionOf(change, "text")
      const target = this.resolve(change.uid)
      if (!text || !target || !label || brief || this.reduced.matches) return []
      if (ownText(target) !== normalizeText(text.after)) return []
      const hold = holdText(target, change, text, this.oldText)
      const ride = this.rides.get(batch)?.get(change.uid)
      if (!hold) return []
      if (hold.veil) this.veils.push(hold.veil)
      if (ride) hold.mask.style.translate = `${ride.x}px ${ride.y}px`
      return hold.mask
    })
    this.overlay.holds.replaceChildren(...holds)
    resume()
  }

  private drop(batch: number) {
    for (const travel of this.followers.get(batch) ?? []) travel.end()
    this.followers.delete(batch)
    this.crowds.delete(batch)
    this.shifts.delete(batch)
    this.rides.delete(batch)
    this.held.delete(batch)
  }

  /** What the edit pushed aside makes room while the cues of the edit move. */
  private async follow(batch: number, items: Item[]) {
    const rides = this.rides.get(batch)
    const travels = this.running.flatMap(({ item, stage }) => {
      const ride = items.includes(item) ? rides?.get(item.change.uid) : undefined
      return ride ? [rideOf(stage.layers, ride)] : []
    })
    travels.push(...(this.followers.get(batch) ?? []))
    const controller = new AbortController()
    this.following = controller
    const clock = new Clock(controller.signal, this.speed)
    const [delay, duration] = motionOf(items)
    try {
      if (travels.length === 0) return
      await clock.wait(delay)
      await Promise.all(travels.map((travel) => travel.run(clock, duration, EASE_BOTH)))
    } catch {
      // Cancelled with the cues.
    } finally {
      for (const travel of travels) travel.end()
      this.drop(batch)
    }
  }

  private async drain() {
    this.draining = true
    while (this.pending.length > 0) {
      const { batch } = this.pending[0]!
      const items = this.pending.filter((item) => item.batch === batch)
      this.pending = this.pending.filter((item) => item.batch !== batch)
      this.playing = batch
      // A removed element cannot be resolved, yet it may be the only thing to name.
      const firsts = new Set<Item>()
      for (const name of new Set(items.map((item) => item.label))) {
        const own = items.filter((item) => item.label === name)
        firsts.add(own.find((item) => this.resolve(item.change.uid)) ?? own[0]!)
      }
      // Every cue measures where things really are, before any element goes back to its old look.
      const resume = this.suspend()
      const cues = items.map((item) => this.perform(item, firsts.has(item)))
      // Every cue has drawn its own cover by now, so the holds can go without a flash.
      this.syncHolds()
      resume()
      await Promise.all([...cues, this.follow(batch, items)])
      this.playing = 0
    }
    this.draining = false
  }

  private async perform(item: Item, named: boolean) {
    const controller = new AbortController()
    const endsAt = performance.now() + durationOf(item) * this.speed
    const stage = this.overlay.stage(item.label, named && item.label !== null)
    const running: Running = { item, stage, controller, endsAt }
    this.running.push(running)
    stage.cursor.note(noteOf(item.change, recipeOf(item.change)))
    // One that was only held is let go by `syncHolds`, once its copy has been drawn.
    const travel = this.carried(item)
    if (travel) {
      this.waiting.delete(item)
      this.moving.add(travel)
    }
    // Removing on abort keeps cancellation synchronous.
    const clear = () => {
      stage.remove()
      if (!travel) return
      travel.end()
      this.moving.delete(travel)
    }
    controller.signal.addEventListener("abort", clear, { once: true })
    try {
      await this.present(item, stage, new Clock(controller.signal, this.speed), travel)
    } catch (error) {
      // Playback must never surface in the host page. Aborts are expected.
      if (!controller.signal.aborted) console.debug("[hotpaint] cue skipped:", error)
    } finally {
      controller.abort()
      this.running = this.running.filter((other) => other !== running)
    }
  }

  private async present(
    { change, label, brief }: Item,
    stage: Stage,
    clock: Clock,
    travel: Travel | undefined,
  ) {
    const recipe = recipeOf(change)
    const still = brief || !label || this.reduced.matches
    // These two have no element to measure: one is gone, the other is the whole page.
    if (recipe === "leave") {
      const leave = actionOf(change, "leave")
      if (leave) await playLeave(stage, change, clock, still)
      return
    }
    if (recipe === "page") return playPage(stage, clock, still ? undefined : travel)

    const target = this.resolve(change.uid)
    if (!target || ownText(target) !== normalizeText(change.after.text)) return this.dropped()
    const box = target.getBoundingClientRect()
    const expected = toViewport(change.after.rect)
    const drifted = Math.abs(box.x - expected.x) > 2 || Math.abs(box.y - expected.y) > 2

    // The page's own animation is the cue. Hotpaint only says where it is.
    if (still || drifted || recipe === "standback") {
      travel?.end()
      stage.selection.show(box)
      if (label) stage.cursor.label(box.x, box.y)
      await clock.wait(HIGHLIGHT_DURATION - 150)
      await stage.selection.fade(clock)
      return
    }
    return playRecipe[recipe]({ stage, target, change, clock, travel, oldText: this.oldText })
  }

  /** Stops everything, and returns the cues of agents that did not come to their end. */
  interrupt(): { change: TargetChange; label: string }[] {
    const running = this.running.filter(({ controller }) => !controller.signal.aborted)
    const cut = [...running.map(({ item }) => item), ...this.pending].flatMap(
      ({ change, label, brief }) => (label && !brief ? [{ change, label }] : []),
    )
    this.cancel()
    return cut
  }

  cancel() {
    this.pending = []
    for (const travel of [
      ...this.waiting.values(),
      ...[...this.followers.values()].flat(),
      ...this.veils,
    ])
      travel.end()
    this.veils = []
    this.waiting.clear()
    this.followers.clear()
    this.crowds.clear()
    this.shifts.clear()
    this.rides.clear()
    this.held.clear()
    this.following?.abort()
    for (const { controller } of this.running) controller.abort()
    this.overlay.clear()
  }
}
