import type { Group, Player } from "../overlay/queue"
import type { MissedOffer } from "../overlay/root"
import { isAgentOwner, type Notice, type Owner } from "../shared/protocol"
import { diffFrames, foldChange, onlyDigitsDiffer } from "./diff"
import {
  authorOf,
  choose,
  Edits,
  LATE_WINDOW,
  MAX_FOCAL,
  RENDER_WINDOW,
  SLOW_WINDOW,
  type Edit,
} from "./edits"
import { handOver } from "./frames"
import { Lookback } from "./lookback"
import { matchFrames } from "./matcher"
import { Meter, nextFrame } from "./meter"
import { rebase, type MissedEdit } from "./missed"
import { Restless } from "./noise"
import { changedOutside } from "./outside"
import { StyleRules } from "./rules"
import { isUncut, ownText, Registry, toViewport } from "./snapshot"
import { Passed, withSteps } from "./steps"
import { Tour } from "./tour"
import {
  actionOf,
  type Frame,
  type Changes,
  type Rect,
  type Shift,
  type TargetChange,
} from "./types"
import { Visits } from "./visits"
import { Witnesses } from "./witnesses"

/** How soon after its cue began an element that is made anew takes the cue over. */
const REMOUNT = 400
/** What changes this soon after an input is the effect of it, and nothing is played. */
const USER_WINDOW = 500
/** This soon after an input, a change without other evidence is shown without a name. */
const USER_DOUBT = 1500
/** A page that was just entered builds itself for this long. */
const NAVIGATION_WINDOW = 1000
/** Without any input for this long, nobody may be looking at a page that is in view. */
const AWAY = 120_000
/** How many measurements wait at most for the edit that explains them. */
const RING = 8
/** Past this age, replaying an edit would visibly rewind a page the user has already read. */
const REWIND_LIMIT = 600
/** Without a bridge, this many places are outlined. */
const MAX_UNEXPLAINED = 3
/** A number that stood still this long is content, not a running counter. */
const STEADY = 3000
/** A page with this few things on it is empty but for a sign that it loads. */
const BARE = 2
/** What a page shows in the place of something that is still on its way. */
const LOADING = [
  '[aria-busy="true"]',
  '[role="progressbar"]',
  ".animate-pulse",
  ".animate-spin",
  ...["skeleton", "spinner", "shimmer", "loader", "loading"].map((word) => `[class*="${word}" i]`),
].join()
/** Such a page is filled when nothing came or went for this long. */
const FILLING = 1000
/** A page this young may have been reloaded by the very edit it is told about. */
const FRESH_PAGE = 5000

type Revision = {
  at: number
  changes: TargetChange[]
  counters: Set<string>
  shifts: Shift[]
  /** The page was being filled. What comes and goes then is the app at work. */
  filling: boolean
}

const currentUrl = () => location.pathname + location.search

type ObserverOptions = {
  /** Receives one line for every decision, so that a missing cue can be explained. */
  log: (line: string) => void
  /** Told which changes are dealt with and need not be sent again. */
  seen: (seq: number) => void
  /** Started by taking the pause away, not by loading the page. */
  resumed: boolean
  /** Whether to animate elements that an edit adds or removes. */
  comings: () => boolean
  /** Told which missed edits can be looked at. */
  offer: (offer: MissedOffer) => void
}

/** Watches the page, turns settled differences into changes and hands them to the player. */
export class Observer {
  private registry = new Registry(() => this.meter.resized())
  private edits = new Edits()
  private witnesses = new Witnesses(this.registry)
  private rules = new StyleRules()
  /** When the change of an element was last shown. */
  private presented = new Map<string, number>()
  /** Changes that arrived while the tab could not be seen. */
  private backlog: Notice[] = []
  /** How the page looked on the way there. */
  private passed = new Passed()
  private visits = new Visits()
  /** Changes that a page learns about after it was loaded. */
  private arrivals: Notice[] = []
  private readyAt = 0
  private stable: Frame = new Map()
  private ring: Revision[] = []
  private revision = 0
  private ready = false
  private disposed = false
  /** The cue that began last. */
  private latest: { at: number; group: Group } | null = null
  private rebaseline = false
  /** The baseline is of another page. */
  private moved = false
  private expiryTimer = 0
  private userAt = -Infinity
  private returning = false
  private hiddenAt = 0
  /** Last sign of a person at this page, a mere pointer move included. */
  private presentAt = performance.now()
  /** Hotpaint itself scrolls to a missed edit. */
  private guiding = false
  readonly tour = new Tour({
    next: () => this.playMissed(),
    idle: () => this.player.idle(),
    busy: () => this.edits.open.some((edit) => !edit.shown),
    changed: () => this.lookback.publish(),
  })
  private lookback: Lookback
  private meter: Meter
  private suppressUntil = 0
  private fillingUntil = 0
  /** How many signs of loading the page had when it was last looked at. */
  private loading = 0
  /** Edits that the page did not follow in time, and how to take back that they were missed. */
  private late: { edit: Edit; found: () => void }[] = []
  private restless = new Restless()
  private textSince = new Map<string, { text: string; at: number }>()
  private url = currentUrl()
  private listeners = new AbortController()

  /** With a live bridge, changes without an operation stay silent. */
  connected = false

  constructor(
    private player: Player,
    private options: ObserverOptions,
  ) {
    player.resolve = (uid) => this.registry.node(uid)
    player.oldText = (node) => this.witnesses.oldText(node)
    this.lookback = new Lookback({
      registry: this.registry,
      witnesses: this.witnesses,
      rules: this.rules,
      page: () => this.url,
      revision: () => this.revision,
      touring: () => this.tour.active,
      offer: options.offer,
      log: options.log,
    })
    this.meter = new Meter({
      registry: this.registry,
      witnesses: this.witnesses,
      rules: this.rules,
      player,
      revision: () => this.revision,
      expecting: () => this.edits.open.length > 0,
      comparing: () => this.ready && !this.returning && !this.rebaseline,
      outdated: () => this.rebaseline,
      mutated: () => this.checkRoute(),
      drifted: () => {
        if (this.ready && this.edits.open.length === 0) this.rebaseline = true
      },
      hurry: () => this.hurry(),
      settled: (frame) => {
        // Nothing is accepted, so the page is measured again shortly.
        if (this.edits.open.length > 0 && this.meter.dirty && this.rules.between) return
        this.commit(frame)
        this.settleRules()
        // The document can be of the next page already, a moment before its address is.
        if (currentUrl() === this.url)
          this.visits.note(this.url, this.registry.all(), this.rules.settled, this.stable)
      },
    })
  }

  start() {
    this.listen()
    this.meter.start()
    this.reset()
  }

  dispose() {
    this.disposed = true
    this.tour.stop()
    this.listeners.abort()
    this.meter.dispose()
    this.registry.dispose()
    clearTimeout(this.expiryTimer)
    this.player.cancel()
    this.dismissMissed()
  }

  /** The bridge is there. Its key also tells whether what is stored belongs to this run. */
  meet(salt: string) {
    const first = this.witnesses.salt === ""
    this.witnesses.salt = salt
    if (!first || !this.lookback.restore()) return
    if (this.ready) this.lookback.search()
    this.lookback.publish()
  }

  /** Somebody is at the page. */
  private present() {
    this.presentAt = performance.now()
    this.lookback.offerUnsure()
  }

  dismissMissed() {
    this.tour.stop()
    this.lookback.clear()
  }

  /** Keep what an edit changed out of view. False when it changed nothing there. */
  private overlooked(edit: Edit): boolean {
    const { touched, places } = changedOutside(edit, {
      registry: this.registry,
      witnesses: this.witnesses,
      rules: this.rules,
      presented: this.presented,
    })
    const born = this.witnesses.bornSince(edit.receivedAt - LATE_WINDOW)
    for (const element of places.slice(0, MAX_FOCAL)) {
      const isNew = born.some((root) => root.contains(element))
      this.lookback.pointOut(element, edit.owner!, isNew)
    }
    if (places.length > 0) {
      this.options.log(
        `edit ${edit.seq}: ${places.length} places outside of the view, kept as missed`,
      )
      this.lookback.publish()
    }
    return touched
  }

  showMissed() {
    this.tour.stop()
    return this.playMissed()
  }

  stopTour() {
    this.tour.stop()
    this.player.cancel()
  }

  /** Go to the next missed edit and play it where its element stands now. False without one. */
  private async playMissed(): Promise<boolean> {
    if (this.guiding || this.disposed) return false
    this.guiding = true
    try {
      this.player.cancel()
      for (let edit = this.lookback.take(); edit; edit = this.lookback.take()) {
        const { change } = edit
        const gone = actionOf(change, "leave")
        const element = gone ? undefined : this.registry.locate(change.after)
        // The element is not on this page any more, so there is nothing to point at.
        if (!gone && !element?.getClientRects().length) continue
        if (gone) scrollToBox(toViewport(gone.rect))
        else if (element && element !== document.body) bringIntoView(element)
        // The scroll event comes with the next frame and must not end the cue.
        await nextFrame()
        await nextFrame()
        if (this.disposed) return false
        this.replay(edit, element)
        return true
      }
      return false
    } finally {
      this.guiding = false
      if (!this.disposed) this.lookback.publish()
    }
  }

  private replay({ change, label, still }: MissedEdit, element: Element | undefined) {
    this.reset()
    const now = element
      ? rebase(change, this.registry.measure(element, this.revision))
      : { change, still: false }
    this.options.log(`missed edit shown${now.still ? ", still: it changed again since" : ""}`)
    this.player.play({ changes: [now.change], label, brief: now.still || still === true })
  }

  /** A UI file changed on disk. The page is expected to follow. */
  notice(notice: Notice, replayed: boolean) {
    const now = performance.now()
    if (notice.owner !== null && !isAgentOwner(notice.owner)) this.lookback.noteOwn()
    if (replayed) return this.noticeAgain(notice, now)
    // The page can be faster than the notice, by less than a frame most of the time.
    this.rules.open(this.meter.dirty)
    if (document.visibilityState !== "visible") {
      // The next edit is about to come, so this is what the ones before it have led to.
      if (this.backlog.length > 0 && this.ready && !this.rules.between)
        this.passed.note(this.meter.capture().values())
      this.backlog.push(notice)
      this.options.log(`edit ${notice.seq}: tab is hidden, kept for the return`)
      return
    }
    // Absorb unrelated drift so the before state is the one the edit starts from.
    if (this.ready && !this.meter.dirty && !this.meter.settling) this.baseline()
    this.edits.add(notice, now, this.url)
    this.options.log(
      `edit ${notice.seq}: ${notice.kind} file changed, owner ${notice.owner ?? "pending"}`,
    )
    if (this.meter.dirty) this.hurry()
    this.claim()
    this.meter.sample()
    this.scheduleExpiry()
  }

  /** Sent again because this page never dealt with it: it was reloading or not connected. */
  private noticeAgain(notice: Notice, now: number) {
    if (!this.options.resumed && (!this.ready || now - this.readyAt < FRESH_PAGE)) {
      this.arrivals.push(notice)
      if (this.ready) this.greet()
      return
    }
    // Pausing means not being shown these, also not afterwards.
    const reason = this.options.resumed
      ? "made while paused, not shown"
      : "missed while disconnected"
    this.options.log(`edit ${notice.seq}: ${reason}`)
    this.options.seen(notice.seq)
  }

  /** The bridge has decided whose a change is. */
  owner(seq: number, owner: Owner) {
    if (!isAgentOwner(owner)) this.lookback.noteOwn()
    this.edits.setOwner(seq, owner)
    for (const notice of [...this.backlog, ...this.arrivals])
      if (notice.seq === seq) notice.owner = owner
    this.options.log(`edit ${seq}: owner ${owner}`)
    this.claim()
    if (this.ready && this.arrivals.length > 0) this.greet()
  }

  /** The bridge went away. Nothing pending may be claimed by a later run. */
  disconnect() {
    this.connected = false
    this.edits.clear()
    this.late = []
    this.rules.close()
    this.meter.clearSamples()
    this.player.cancel()
  }

  /** Cancel motion, forget the past and take the next settled state as the new baseline. */
  private reset() {
    this.player.cancel()
    this.ring = []
    this.rebaseline = true
    this.meter.restart()
  }

  private listen() {
    const { signal } = this.listeners
    const options = { capture: true, passive: true, signal }
    const onUser = (event: Event) => {
      // Escape ends everything, also with the focus on a button of Hotpaint.
      if (event instanceof KeyboardEvent && event.key === "Escape") this.tour.stop()
      if (event.target instanceof Element && event.target.closest("hotpaint-overlay")) return
      // The click that brings the window back must not erase what it came back to see.
      if (this.returning) return
      if (this.guiding && event.type === "scroll") return
      this.tour.stop()
      this.present()
      this.userAt = performance.now()
      this.suppressUntil = Math.max(this.suppressUntil, this.userAt + USER_WINDOW)
      this.reset()
    }
    for (const type of ["pointerdown", "keydown", "input", "wheel", "touchmove"])
      window.addEventListener(type, onUser, options)
    window.addEventListener("pointermove", () => this.present(), options)
    window.addEventListener("resize", onUser, options)
    window.addEventListener("scroll", onUser, options)
    window.addEventListener("pageshow", (event) => event.persisted && this.reset(), { signal })
    document.addEventListener("visibilitychange", () => this.onVisibility(), { signal })
    window.addEventListener("popstate", () => this.checkRoute(), { signal })
  }

  /**
   * The page as it was when the tab was hidden stays the baseline while an agent edits behind
   * the user's back, so that coming back shows where.
   */
  private onVisibility() {
    if (document.visibilityState !== "visible") {
      this.hiddenAt = performance.now()
      this.tour.stop()
      this.player.cancel()
      return
    }
    this.present()
    const url = currentUrl()
    if (this.backlog.length === 0 || !this.ready || url !== this.url) {
      const page = this.url
      this.passed.take()
      for (const notice of this.backlog.splice(0)) {
        this.options.seen(notice.seq)
        this.lookback.addElsewhere({ ...notice, page })
      }
      this.checkRoute()
      return this.reset()
    }
    this.player.cancel()
    this.ring = []
    this.returning = true
    this.meter.restart()
  }

  /**
   * A page that was reloaded has no memory of how it looked. What it can still do is find
   * the texts that the edits brought in.
   */
  private greet() {
    const notices = this.arrivals.filter((notice) => notice.owner !== null)
    if (notices.length < this.arrivals.length) return
    this.arrivals = []
    for (const { seq } of notices) this.options.seen(seq)
    const theirs = notices.filter((notice) => isAgentOwner(notice.owner)).reverse()
    if (theirs.length === 0) return
    /** The last of them whose new text this is. */
    const noticeOf = (text: string) => {
      const token = text === "" ? "" : this.witnesses.tokenOf(text)
      return theirs.find((notice) => notice.added.includes(token))
    }
    const authors = new Map<string, string>()
    const explained = new Set<Notice>()
    const found = [...this.stable.values()].filter(({ uid, text }) => {
      const notice = noticeOf(text)
      if (!notice) return false
      explained.add(notice)
      authors.set(uid, notice.owner!)
      return true
    })
    let below = 0
    for (const element of this.registry.outOfView()) {
      const notice = noticeOf(ownText(element))
      if (!notice) continue
      explained.add(notice)
      if (below++ < MAX_FOCAL) this.lookback.pointOut(element, notice.owner!)
    }
    for (const notice of theirs)
      if (!explained.has(notice)) this.lookback.addElsewhere({ ...notice, page: this.url })
    this.lookback.publish()
    this.options.log(
      `after a reload: ${found.length} places carry text of the edits before it, ` +
        `${below} more are out of view`,
    )
    this.player.play({
      changes: found.slice(0, MAX_FOCAL).map((snapshot) => ({
        uid: snapshot.uid,
        before: snapshot,
        after: snapshot,
        actions: [{ kind: "appear", uid: snapshot.uid }],
      })),
      label: theirs[0]!.owner,
      authors,
      brief: true,
    })
  }

  /**
   * Tells whether a style rule that changed since the edit applies to a target, or to a
   * wrapper around it that is not shown as a change itself.
   */
  private ruleHits(changes: TargetChange[]): (uid: string) => boolean {
    const matches = this.rules.changes(() =>
      [...this.stable.keys()].flatMap((uid) => this.registry.node(uid) ?? []),
    )
    if (!matches) return () => false
    const changed = new Set(changes.map((change) => this.registry.node(change.uid)))
    return (uid) => {
      const node = this.registry.node(uid)
      if (node === undefined || node === document.body) return false
      const ruled = matches(node)
      return ruled !== null && (ruled === node || !changed.has(ruled))
    }
  }

  private checkRoute() {
    const url = currentUrl()
    if (url === this.url) return
    this.url = url
    this.moved = true
    this.late = []
    this.tour.stop()
    this.suppressUntil = performance.now() + NAVIGATION_WINDOW
    this.lookback.enter(this.visits.of(url))
    this.lookback.publish()
    this.reset()
  }

  /**
   * The page changes right after an agent changed a file. This runs before the browser paints
   * that change, so the cue can start from the old look without the new one flashing first.
   * Whatever is not final yet, such as a stylesheet still on its way, is picked up by the
   * usual settled measurement afterwards.
   */
  private hurry() {
    const edits = this.edits.open
    if (edits.length === 0) return
    if (edits.some((edit) => !isAgentOwner(edit.owner))) {
      if (edits.some((edit) => edit.owner === null))
        this.options.log(
          "the page changed before the owner was known: the cue starts a moment late",
        )
      return
    }
    // A measurement that is under way does not matter: it will find nothing new after this.
    if (!this.connected || !this.ready || this.rebaseline || this.returning) return
    if (document.visibilityState !== "visible" || performance.now() < this.suppressUntil) return
    // The elements get their class names in a moment. Until then they have lost their style.
    if (this.rules.between) return
    this.commit(this.meter.capture())
  }

  private settleRules() {
    if (!this.meter.dirty && this.edits.open.length === 0) this.rules.settle()
  }

  private baseline() {
    this.stable = this.meter.capture()
    this.remember(this.stable, performance.now())
  }

  /** Take a frame as the new state of the page, and deal with what is different in it. */
  private commit(frame: Frame) {
    const now = performance.now()
    const before = this.stable
    this.meter.accept()
    this.stable = frame
    this.revision++
    const { returning, moved } = this
    const loading = document.querySelectorAll(LOADING).length
    const arrived = loading < this.loading
    this.loading = loading
    const wasReady = this.ready
    const silent = this.rebaseline || !wasReady || now < this.suppressUntil
    this.returning = false
    this.moved = false
    this.rebaseline = false
    this.ready = true
    if (!wasReady) this.readyAt = now
    const since = this.textSince
    this.remember(frame, now)
    if (returning) return this.welcome(before, frame, now, silent)

    this.lookback.search()
    if (this.arrivals.length > 0) this.greet()
    if (silent) {
      if (wasReady && !moved) this.salvage(before, frame, now)
      return
    }
    this.rejoin(before, frame, now)
    const found = this.withoutEntrances(diffFrames(before, frame))
    this.restless.record(found, now, this.edits.open.length > 0)
    if (found.length === 0) return
    const changes = this.foldIntoWaiting(found)
    const isTicking = ({ uid }: TargetChange) => now - (since.get(uid)?.at ?? now) < STEADY
    const counters = new Set(
      changes.filter((change) => isCounter(change) && isTicking(change)).map(({ uid }) => uid),
    )
    const isBare = Math.min(before.size, frame.size) <= BARE
    const isFilled = arrived || found.some(isPlaceholder)
    if (isFilled || ((isBare || now < this.fillingUntil) && found.some(comesOrGoes)))
      this.fillingUntil = now + FILLING
    const filling = now < this.fillingUntil
    // Class names that never came: the page has looked like this since the stylesheet did.
    const at = this.rules.waitingSince ?? now
    this.rules.waitingSince = null
    this.ring.push({ at, changes, counters, shifts: found.shifts ?? [], filling })
    if (this.ring.length > RING) this.ring.shift()
    this.claim()
  }

  /**
   * An element that was made anew moves in once more and loads its picture again, and what a
   * closed panel cuts off comes with it. That is the app at work, not the edit.
   */
  private withoutEntrances(found: Changes): Changes {
    const since = Math.min(...this.edits.open.map((edit) => edit.receivedAt)) - LATE_WINDOW
    const born = this.witnesses.bornSince(since)
    if (born.length === 0) return found
    const isEntrance = ({ uid, before, actions }: TargetChange) => {
      const node = this.registry.node(uid)
      if (!node) return false
      if (actions.every(({ kind }) => kind === "appear")) return !isUncut(node)
      return (
        before.uid === uid &&
        actions.every(({ kind, ...action }) => {
          const property = "property" in action ? action.property : ""
          return kind === "style" && (property === "standback" || property === "source")
        }) &&
        born.some((element) => element.contains(node))
      )
    }
    const kept: Changes = found.filter((change) => !isEntrance(change))
    kept.shifts = found.shifts
    return kept
  }

  /** A newer change of the same element replaces the older, unpresented one. */
  private foldIntoWaiting(found: TargetChange[]): TargetChange[] {
    let changes = found
    for (const revision of this.ring) {
      revision.changes = revision.changes.filter((older) => {
        const index = changes.findIndex((newer) => newer.uid === older.uid)
        if (index < 0) return true
        const folded = foldChange(older, changes[index]!)
        changes = changes.flatMap((change, i) => (i !== index ? [change] : folded ? [folded] : []))
        return false
      })
    }
    return changes
  }

  /** The user is back at the tab: say where agents edited the page behind it. */
  private welcome(before: Frame, frame: Frame, now: number, silent: boolean) {
    const notices = this.backlog.splice(0)
    const passed = this.passed.take()
    for (const { seq } of notices) this.options.seen(seq)
    const changes = diffFrames(before, frame)
    const away = new Edits()
    for (const notice of notices) away.add(notice, this.hiddenAt, this.url)
    const { salt } = this.witnesses
    const evidence = this.witnesses.evidenceFor(changes, -Infinity, this.stable)
    const idle = silent || !notices.some((notice) => isAgentOwner(notice.owner))
    const noisy = () => this.restless.noisy(changes, now, true)
    const choice = idle
      ? null
      : choose(changes, away.open, salt, evidence, this.ruleHits(changes), noisy())
    this.markPresented(choice?.all ?? [], now)
    let outside = false
    for (const edit of away.open) if (this.overlooked(edit)) outside = true
    // Nothing here has to do with them, so they belong to a page that is not open.
    if (!choice && !outside) for (const edit of away.open) this.lookback.addElsewhere(edit)
    if (this.edits.open.length === 0) this.rules.close()
    if (!choice) {
      const reason = idle ? "none of an agent or nothing to compare" : "the page looks the same"
      this.options.log(`return: ${notices.length} edits, ${reason}`)
      return
    }
    const { changes: shown, all, total, level } = choice
    this.options.log(`return: ${shown.length} of ${total} places shown, ${level}`)
    // The moment has passed, so this says where and does not replay.
    const label = (change: TargetChange) => authorOf(change, away.open, salt, evidence)!
    const authors = new Map(shown.map((change) => [change.uid, label(change)]))
    this.player.play({ changes: shown, label: label(shown[0]!), authors, brief: true })
    const steps = all.map((change) => withSteps(change, passed.get(change.uid) ?? []))
    this.lookback.keep(steps, "certain", label)
  }

  private markPresented(changes: TargetChange[], now: number) {
    for (const { uid } of changes) this.presented.set(uid, now)
  }

  /**
   * Svelte first writes the new styles of a component and then makes its elements anew. The
   * cue for the styles has just begun by then, on elements that are gone. It starts over on
   * those that took their place.
   */
  private rejoin(before: Frame, frame: Frame, now: number) {
    const cue = this.latest
    if (!cue || now - cue.at > REMOUNT) return
    const { changes } = cue.group
    if (!changes.some(({ uid }) => before.has(uid) && !this.registry.node(uid))) return
    if (!this.player.retract(new Set(changes.map(({ uid }) => uid)))) return
    const group = handOver(cue.group, matchFrames(before, frame).pairs)
    this.markPresented(group.changes, now)
    // A second remount counts from the same moment, so this cannot go on forever.
    this.latest = { at: cue.at, group }
    this.options.log("the elements of the cue were made anew: it starts over on the new ones")
    this.player.play(group)
  }

  /**
   * The user is clicking, typing or scrolling, so nothing is played. What an edit changed in
   * that moment is kept, as far as the source says the same: the rest can be the user's doing.
   */
  private salvage(before: Frame, frame: Frame, now: number) {
    const edits = this.edits.open.filter((edit) => isAgentOwner(edit.owner))
    if (edits.length === 0) return
    const changes = diffFrames(before, frame)
    if (changes.length === 0) return
    const since = Math.min(...edits.map((edit) => edit.receivedAt)) - LATE_WINDOW
    const evidence = this.witnesses.evidenceFor(changes, since, this.stable)
    const hits = this.ruleHits(changes)
    const choice = choose(changes, edits, this.witnesses.salt, evidence, hits, new Set())
    if (!choice || choice.explained.length === 0) return
    for (const edit of edits) edit.shown = choice.level
    this.markPresented(choice.explained, now)
    const { salt } = this.witnesses
    this.lookback.keep(choice.explained, "certain", (change) =>
      authorOf(change, edits, salt, evidence)!,
    )
    this.options.log(
      `${choice.explained.length} places changed while you were busy, kept as missed`,
    )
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

  /** Tie recent page changes to the file changes that caused them, and present them. */
  private claim() {
    const now = performance.now()
    const edits = this.edits.open
    const fresh = edits.length > 0 ? RENDER_WINDOW : LATE_WINDOW
    this.claimLate(now)
    this.ring = this.ring.filter(({ at, changes }) => {
      if (changes.length === 0) return false
      if (now - at <= fresh) return true
      if (this.connected)
        this.options.log(`${changes.length} places changed without a file change: ignored`)
      return false
    })
    // What was over well before the first of them, such as the page loading, is not theirs.
    const since = Math.min(...edits.map((edit) => edit.receivedAt)) - LATE_WINDOW
    if (edits.length > 0) this.ring = this.ring.filter(({ at }) => at >= since)
    // The notice of a file change is on its way, or its owner is.
    const undecided = edits.length === 0 || edits.some((edit) => edit.owner === null)
    for (const revision of this.ring) {
      if (this.connected && undecided) continue
      const noisy = this.restless.noisy(revision.changes, now, this.connected)
      for (const uid of revision.counters) noisy.add(uid)
      const claimed = { ...revision }
      revision.changes = []
      if (this.connected) this.show(claimed, edits, noisy, now)
      else this.outline(claimed.changes, noisy)
    }
    this.ring = this.ring.filter(({ changes }) => changes.length > 0)
  }

  /**
   * A slow app shows an edit long after it was made. By then only the words of the source can
   * tell that a change is its work.
   */
  private claimLate(now: number) {
    this.late = this.late.filter(({ edit }) => now - edit.receivedAt < SLOW_WINDOW)
    if (!this.connected || this.edits.open.length > 0) return
    const { salt } = this.witnesses
    const explainedBy = (changes: TargetChange[], edits: Edit[]) => {
      const since = Math.min(...edits.map((edit) => edit.receivedAt))
      const evidence = this.witnesses.evidenceFor(changes, since, this.stable)
      return choose(changes, edits, salt, evidence, () => false, new Set())?.explained ?? []
    }
    for (const revision of this.ring) {
      const { changes } = revision
      const found = this.late.filter(({ edit }) => explainedBy(changes, [edit]).length > 0)
      if (found.length === 0) continue
      const edits = found.map(({ edit }) => edit)
      this.options.log(`edit ${edits.map(({ seq }) => seq).join(", ")}: the page followed late`)
      this.late = this.late.filter((entry) => !found.includes(entry))
      for (const entry of found) entry.found()
      revision.changes = []
      this.show({ ...revision, changes: explainedBy(changes, edits) }, edits, new Set(), now)
    }
  }

  /**
   * Without a bridge nobody says what an edit is. Content that comes and goes is the app at
   * work.
   */
  private outline(changes: TargetChange[], noisy: Set<string>) {
    const shown = changes.filter((change) => !noisy.has(change.uid) && !comesOrGoes(change))
    this.player.play({ changes: shown.slice(0, MAX_UNEXPLAINED), label: null, brief: true })
  }

  /** Play what the open edits explain of the changes of one revision. */
  private show(
    { at, changes, shifts, filling }: Revision,
    edits: Edit[],
    noisy: Set<string>,
    now: number,
  ) {
    if (!edits.some((edit) => isAgentOwner(edit.owner))) {
      this.options.log(`${changes.length} places changed after your own edit: not shown`)
      return
    }
    const { salt } = this.witnesses
    const since = Math.min(...edits.map((edit) => edit.receivedAt)) - LATE_WINDOW
    const evidence = this.witnesses.evidenceFor(changes, since, this.stable)
    const choice = choose(changes, edits, salt, evidence, this.ruleHits(changes), noisy)
    if (choice && filling) {
      choice.all = choice.explained
      choice.changes = choice.explained.slice(0, MAX_FOCAL)
      choice.total = choice.explained.length
    }
    if (!choice || choice.total === 0) {
      this.options.log(
        `${changes.length} places changed, none in a way the edit explains: not shown`,
      )
      return
    }
    const author = (change: TargetChange) => authorOf(change, edits, salt, evidence)!
    // A guess next to a click of the user could be the click.
    const doubtful = choice.level === "visual" && now - this.userAt <= USER_DOUBT
    const label = doubtful ? null : author(choice.changes[0]!)
    const authors = new Map(choice.changes.map((change) => [change.uid, author(change)]))
    for (const edit of edits) edit.shown = choice.level
    const calm = !this.options.comings() && choice.all.some(comesOrGoes)
    const wanted = (change: TargetChange) => !calm || !comesOrGoes(change)
    // Owned edits are not ticks, however quickly they follow each other.
    for (const change of choice.changes) {
      this.restless.forget(change)
      const known = this.textSince.get(change.uid)
      if (known) known.at = -Infinity
    }
    this.markPresented(choice.all, now)
    if (label) this.lookback.keep(choice.all, now - this.presentAt > AWAY ? "unsure" : null, author)
    const brief = now - at > REWIND_LIMIT
    this.options.log(
      `shown: ${choice.changes.length} of ${choice.total} places, ${choice.level}` +
        `${label ? "" : ", unnamed"}${brief ? ", still" : ""}`,
    )
    const crowd = choice.all.slice(choice.changes.length).filter(wanted)
    const group: Group = {
      changes: choice.changes.filter(wanted),
      label,
      authors,
      brief,
      // A new element that stands there at once needs its room at once.
      shifts: calm ? undefined : shifts,
      crowd,
    }
    if (calm) this.options.log("added and removed elements are not animated: turned off")
    this.latest = { at: now, group }
    this.player.play(group)
  }

  private scheduleExpiry() {
    clearTimeout(this.expiryTimer)
    const edits = this.edits.open
    if (edits.length === 0) return
    const next = Math.min(...edits.map((edit) => edit.deadline)) - performance.now()
    this.expiryTimer = window.setTimeout(() => this.expire(), Math.max(0, next) + 1)
  }

  private expire() {
    for (const edit of this.edits.expire(performance.now())) {
      if (!this.overlooked(edit) && !edit.shown) {
        this.options.log(`edit ${edit.seq}: the page did not change`)
        const found = this.lookback.addElsewhere(edit)
        if (isAgentOwner(edit.owner)) this.late.push({ edit, found })
      }
      this.options.seen(edit.seq)
    }
    if (this.edits.open.length === 0) {
      this.rules.close()
      this.settleRules()
      this.claim()
    }
    this.scheduleExpiry()
  }
}

/** Scrolls until a box is in view. One that is there already stays where it is. */
function scrollToBox({ y, height }: Rect) {
  if (y >= 0 && y + height <= window.innerHeight) return
  window.scrollBy({ top: y + height / 2 - window.innerHeight / 2, behavior: "instant" })
}

function bringIntoView(element: Element) {
  const { top, bottom } = element.getBoundingClientRect()
  if (top < 0 || bottom > window.innerHeight)
    element.scrollIntoView({ block: "center", behavior: "instant" })
}

const isCounter = (change: TargetChange) =>
  change.actions.every(
    (action) => action.kind === "text" && onlyDigitsDiffer(action.before, action.after),
  )

/** Text such as "Loading…" that gave way to something. */
const isPlaceholder = ({ before, actions }: TargetChange) =>
  /(…|\.\.\.)$/.test(before.text) && actions.some(({ kind }) => kind === "text" || kind === "leave")

const comesOrGoes = (change: TargetChange) =>
  change.actions.every((action) => action.kind === "appear" || action.kind === "leave")
