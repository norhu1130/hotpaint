import type { Group, Player } from "../overlay/queue"
import type { MissedOffer } from "../overlay/root"
import { isAgentOwner, type Notice, type Owner } from "../shared/protocol"
import { diffFrames, foldChange, onlyDigitsDiffer } from "./diff"
import {
  authorsOf,
  choose,
  type Choice,
  Edits,
  LATE_WINDOW,
  MAX_FOCAL,
  RENDER_WINDOW,
  SLOW_WINDOW,
  type Edit,
} from "./edits"
import { handOver } from "./frames"
import { Ledger, replacedBy } from "./ledger"
import { Lookback } from "./lookback"
import { matchFrames } from "./matcher"
import { Meter, nextFrame } from "./meter"
import { rebase, type MissedEdit } from "./missed"
import { Restless } from "./noise"
import { changedOutside } from "./outside"
import { StyleRules } from "./rules"
import { isUncut, Registry, textsOf, toViewport } from "./snapshot"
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
import { classFinder, Visits } from "./visits"
import { asWholes } from "./wholes"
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
/** So many changes can still be corrected. */
const MAX_RECENT = 50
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
/** Edits that are sent again come one by one. They are looked for together. */
const GATHER = 50

type Revision = {
  at: number
  changes: TargetChange[]
  counters: Set<string>
  shifts: Shift[]
  remade: Set<string>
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
  /** Told how many edits of agents were not found on the page. */
  lost: (count: number) => void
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
  /** Those of them that the baseline may contain already, so that comparing cannot find them. */
  private absorbed = new Set<number>()
  /** The last ones, as a late hook can still say that one is not the developer's. */
  private recent = new Map<number, Notice>()
  /** How the page looked on the way there. */
  private passed = new Passed()
  private visits = new Visits()
  /** Changes that a page learns about after it was loaded. */
  private arrivals: Notice[] = []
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
  private greetTimer = 0
  /** Cues that the user stopped last, by whatever they did. */
  private cut: { at: number; cues: ReturnType<Player["interrupt"]> } = { at: -Infinity, cues: [] }
  /** How often the bridge was reached. */
  private meetings = 0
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
  private ledger: Ledger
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
    player.dropped = () => options.log("a cue was dropped: its element changed or is gone")
    player.oldText = (node) => this.witnesses.oldText(node)
    this.ledger = new Ledger({
      salt: () => this.witnesses.salt,
      report: options.lost,
      log: options.log,
    })
    this.lookback = new Lookback({
      placed: (seq) => this.ledger.settle(seq, "kept"),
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
    clearTimeout(this.greetTimer)
    this.player.cancel()
    this.dismissMissed()
    this.dismissLost()
    this.ledger.dispose()
  }

  /** The bridge is there. Its key also tells whether what is stored belongs to this run. */
  meet(salt: string) {
    this.meetings++
    const first = this.witnesses.salt === ""
    this.witnesses.salt = salt
    if (first) this.ledger.restore()
    if (!first || !this.lookback.restore()) return
    if (this.ready) this.lookback.search()
    this.lookback.publish()
  }

  /** Somebody is at the page. */
  private present() {
    this.presentAt = performance.now()
    this.lookback.offerUnsure()
  }

  dismissLost() {
    this.ledger.clear()
  }

  dismissMissed() {
    this.tour.stop()
    this.lookback.clear()
  }

  /** Keep what an edit changed out of view. False when it changed nothing there. */
  private overlooked(edit: Edit): boolean {
    const recent = [...this.recent.values()].filter(({ owner }) => isAgentOwner(owner))
    const { touched, places, unclear } = changedOutside(edit, {
      registry: this.registry,
      witnesses: this.witnesses,
      rules: this.rules,
      presented: this.presented,
      isKnown: (token) =>
        recent.some(({ added, removed }) => added.includes(token) || removed.includes(token)),
      userAt: this.userAt,
    })
    if (unclear) edit.blind = true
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
    if (notice.owner !== null && !isAgentOwner(notice.owner)) this.lookback.noteOwn(notice.seq)
    this.recent.set(notice.seq, notice)
    if (this.recent.size > MAX_RECENT) this.recent.delete(this.recent.keys().next().value!)
    if (replayed) return this.noticeAgain(notice)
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
  private noticeAgain(notice: Notice) {
    // Pausing means not being shown these, also not afterwards.
    if (this.options.resumed && this.meetings === 1) {
      this.options.log(`edit ${notice.seq}: made while paused, not shown`)
      return this.options.seen(notice.seq)
    }
    if (this.ledger.isDone(notice.seq)) return this.options.seen(notice.seq)
    const waiting = [...this.backlog, ...this.arrivals].find(({ seq }) => seq === notice.seq)
    if (waiting) {
      // Whose it is can have been decided while there was no connection.
      waiting.owner = notice.owner ?? waiting.owner
      return this.greetSoon()
    }
    if (this.ready && document.visibilityState !== "visible") {
      this.options.log(`edit ${notice.seq}: made without a connection, kept for the return`)
      this.backlog.push(notice)
      this.absorbed.add(notice.seq)
      return
    }
    this.arrivals.push(notice)
    clearTimeout(this.greetTimer)
    this.greetTimer = window.setTimeout(() => {
      this.greetSoon()
    }, GATHER)
  }

  /** With a page that is measured as it is now. Otherwise the next measurement does this. */
  private greetSoon() {
    if (this.ready && !this.rebaseline && !this.meter.dirty && this.arrivals.length > 0)
      this.greet()
  }

  /** The bridge has decided whose a change is. */
  owner(seq: number, owner: Owner) {
    const known = this.recent.get(seq)
    if (!isAgentOwner(owner)) this.lookback.noteOwn(seq)
    else if (known?.owner === "user") {
      this.lookback.forgetOwn(seq)
      this.correct({ ...known, owner })
    }
    if (known) known.owner = owner
    this.edits.setOwner(seq, owner)
    for (const notice of [...this.backlog, ...this.arrivals])
      if (notice.seq === seq) notice.owner = owner
    this.options.log(`edit ${seq}: owner ${owner}`)
    this.claim()
    this.greetSoon()
  }

  /** When the page has followed already, it is looked for like one from before a reload. */
  private correct(notice: Notice) {
    this.options.log(`edit ${notice.seq}: the hook came late`)
    if (this.edits.open.some(({ seq, spent }) => seq === notice.seq && !spent)) return
    this.edits.drop(notice.seq)
    if ([...this.backlog, ...this.arrivals].some(({ seq }) => seq === notice.seq)) return
    if (document.visibilityState === "visible") this.arrivals.push(notice)
    else {
      this.backlog.push(notice)
      this.absorbed.add(notice.seq)
    }
  }

  /** The bridge went away. Nothing pending may be claimed by a later run. */
  disconnect() {
    this.connected = false
    // The others are sent again. What was shown need not be.
    for (const edit of this.edits.clear()) if (edit.own) this.ledger.settle(edit.seq, "shown")
    this.late = []
    if (this.backlog.length === 0) this.rules.close()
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
      if (this.returning || this.backlog.length > 0) return
      if (this.guiding && event.type === "scroll") return
      this.tour.stop()
      this.present()
      this.userAt = performance.now()
      this.suppressUntil = Math.max(this.suppressUntil, this.userAt + USER_WINDOW)
      const cut = this.player.interrupt()
      if (cut.length > 0) this.cut = { at: this.userAt, cues: cut }
      this.reset()
      if (document.visibilityState !== "visible") this.takeLeave()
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
      const cut = this.player.interrupt()
      // Opening a tab can first resize this one or press a key in it, which stops the cues.
      if (this.hiddenAt - this.cut.at < USER_WINDOW) cut.push(...this.cut.cues)
      this.cut = { at: -Infinity, cues: [] }
      const isFresh = this.takeLeave()
      // What waits to be claimed was measured already, and is kept as soon as it is.
      if (this.ready && this.ring.length === 0) {
        for (const { notice, owner, blind } of this.edits.putOff()) {
          this.backlog.push({ ...notice, owner })
          if (blind || isFresh) this.absorbed.add(notice.seq)
        }
        this.scheduleExpiry()
      }
      for (const { change, label } of cut) this.lookback.keep([change], "certain", () => label)
      return
    }
    this.present()
    const url = currentUrl()
    // Left before it was measured. The new text can still be found once it is.
    if (!this.ready && url === this.url) this.arrivals.push(...this.backlog.splice(0))
    if (this.backlog.length === 0 || !this.ready || url !== this.url) {
      const page = this.url
      this.passed.take()
      for (const notice of this.backlog.splice(0)) {
        this.options.seen(notice.seq)
        this.leave(notice, page, true)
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
   * A key, a click or a new row of tabs often comes right before the tab is hidden, and has just
   * made the baseline void. The usual measurement would have to wait for the return, when the
   * edits are in the page already. A page that was just entered can still be filling itself.
   */
  private takeLeave(): boolean {
    const entering = this.suppressUntil > this.userAt + USER_WINDOW
    if (!this.ready || !this.rebaseline || (entering && performance.now() < this.suppressUntil))
      return false
    this.baseline()
    for (const { seq } of this.backlog) this.absorbed.add(seq)
    this.meter.accept()
    this.rebaseline = false
    this.suppressUntil = 0
    return true
  }

  /** An edit that nothing on the open page shows. It is looked for on the next ones. */
  private leave(notice: Notice, page: string, blind: boolean) {
    if (!isAgentOwner(notice.owner)) return
    this.ledger.settle(notice.seq, blind ? "lost" : "elsewhere")
    this.awaitLate(new Edits().add(notice, performance.now(), page))
  }

  /** The page can still follow, much later than most do. */
  private awaitLate(edit: Edit) {
    const found = this.lookback.addElsewhere(edit)
    if (edit.page === this.url) this.late.push({ edit, found })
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
    /** The last of them whose new text this element has. */
    const byToken = new Map<string, Notice>()
    for (const notice of theirs)
      for (const token of notice.added) if (!byToken.has(token)) byToken.set(token, notice)
    const noticeOf = (element: Element) =>
      textsOf(element)
        .flatMap((text) => byToken.get(this.witnesses.tokenOf(text)) ?? [])
        .sort((a, b) => b.seq - a.seq)[0]
    const authors = new Map<string, string>()
    const causes = new Map<string, Notice>()
    const explained = new Set<Notice>()
    const found = [...this.stable.values()].filter(({ uid }) => {
      const element = this.registry.node(uid)
      const notice = element && noticeOf(element)
      if (!notice) return false
      explained.add(notice)
      causes.set(uid, notice)
      authors.set(uid, notice.owner!)
      return true
    })
    const inPage = this.registry.all().filter((element) => element.getClientRects().length > 0)
    const byClass = classFinder(inPage, this.witnesses.salt, undefined)
    let styled = 0
    for (const notice of theirs) {
      if (explained.has(notice)) continue
      const places = byClass(new Set(notice.added)).slice(0, MAX_FOCAL)
      for (const element of places) this.lookback.pointOut(element, notice.owner!, false)
      if (places.length > 0) explained.add(notice)
      styled += places.length
    }
    const isHidden = document.visibilityState !== "visible"
    const played = isHidden ? [] : found.slice(0, MAX_FOCAL)
    const seen = new Set(played.map(({ uid }) => causes.get(uid)!))
    const rest = found.flatMap(({ uid }) => {
      const notice = causes.get(uid)!
      return seen.has(notice) ? [] : [{ element: this.registry.node(uid)!, notice }]
    })
    const below = this.registry.outOfView().flatMap((element) => {
      const notice = noticeOf(element)
      return notice ? [{ element, notice }] : []
    })
    for (const { notice } of below) explained.add(notice)
    for (const { element, notice } of [...oneForEach(rest), ...oneForEach(below)])
      this.lookback.pointOut(element, notice.owner!)
    const isReplaced = replacedBy(notices)
    for (const notice of theirs)
      if (explained.has(notice)) this.ledger.settle(notice.seq, seen.has(notice) ? "shown" : "kept")
      else if (isReplaced(notice)) this.ledger.settle(notice.seq, "replaced")
      else this.leave(notice, this.url, true)
    this.lookback.publish()
    this.options.log(
      `edits made before this look at the page: ${found.length} places carry their text, ` +
        `${below.length} more are out of view, ${styled} carry their class names`,
    )
    if (isHidden) return
    this.player.play({
      changes: played.map((snapshot) => ({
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
    this.commit(this.meter.capture(), true)
  }

  private settleRules() {
    if (!this.meter.dirty && this.edits.open.length === 0) this.rules.settle()
  }

  private baseline() {
    this.stable = this.meter.capture()
    this.remember(this.stable, performance.now())
  }

  /**
   * Take a frame as the new state of the page, and deal with what is different in it. One that
   * was measured in a hurry can show parts that are not complete yet.
   */
  private commit(frame: Frame, hurried = false) {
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
    const since = this.textSince
    this.remember(frame, now)
    if (returning) return this.welcome(before, frame, now, silent)

    this.lookback.search()
    if (this.arrivals.length > 0) this.greet()
    if (silent) {
      for (const edit of this.edits.open) if (!isAgentOwner(edit.owner)) edit.spent = true
      if (wasReady && !moved) this.salvage(before, frame, now)
      else for (const edit of this.edits.open) edit.blind = true
      for (const { seq } of this.backlog) this.absorbed.add(seq)
      return
    }
    this.rejoin(before, frame, now)
    let found = this.withoutEntrances(diffFrames(before, frame))
    if (hurried) found = this.withoutUnfinished(found, frame)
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
    const { shifts = [], remade = new Set<string>() } = found
    this.ring.push({ at, changes, counters, shifts, remade, filling })
    if (this.ring.length > RING) this.ring.shift()
    // Nothing else may happen, and then nobody would ask whose these changes are.
    if (this.late.length > 0) window.setTimeout(() => this.claim(), LATE_WINDOW + 1)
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
    return only(found, (change) => !isEntrance(change))
  }

  /**
   * A component that is made anew begins with its first state: a button without its icon, or a
   * greeting without the name. Its effects bring the rest a moment later. What the source does
   * not say is therefore left as it was in the frame, for the measurement of the settled page.
   */
  private withoutUnfinished(found: Changes, frame: Frame): Changes {
    const edits = this.edits.open
    const since = Math.min(...edits.map((edit) => edit.receivedAt)) - LATE_WINDOW
    const born = this.witnesses.bornSince(since)
    const isBorn = (node: Element | undefined) =>
      node !== undefined && born.some((element) => element.contains(node))
    const isAnew = (change: TargetChange) =>
      comesOrGoes(change)
        ? isBorn(this.registry.parentOf(change.before))
        : change.before.uid !== change.uid && actionOf(change, "text") !== undefined
    const anew = born.length > 0 ? found.filter(isAnew) : []
    if (anew.length === 0) return found
    const evidence = this.witnesses.evidenceFor(anew, since, frame)
    const { salt } = this.witnesses
    const choice = choose(anew, edits, salt, evidence, this.ruleHits(anew), new Set())
    const unfinished = new Set(anew.filter((change) => !choice?.explained.includes(change)))
    for (const change of unfinished) {
      const gone = actionOf(change, "leave")
      if (!gone) removeWithin(frame, change.uid, actionOf(change, "appear") !== undefined)
      if (!actionOf(change, "appear"))
        for (const old of [change.before, ...(gone?.inside ?? [])]) frame.set(old.uid, old)
    }
    return only(found, (change) => !unfinished.has(change))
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

  /**
   * Where the pointer or the focus is by now, a new style is taken for its effect. What was
   * rewritten behind the hidden tab, or has a changed rule, cannot be.
   */
  private withPointerOf(frame: Frame, left: Frame): Frame {
    const back = this.presentAt
    const rewritten = new Set(
      this.witnesses
        .rewrittenSince(this.hiddenAt)
        .flatMap(({ element, at }) => (at < back ? [element] : [])),
    )
    const nodeOf = (uid: string) => this.registry.node(uid)
    const matches = this.rules.changes(() => [...left.keys()].flatMap((uid) => nodeOf(uid) ?? []))
    const { page, outside, animating, plain } = left
    const before: Frame = Object.assign(new Map(left), { page, outside, animating, plain })
    for (const [uid, snapshot] of left) {
      const node = nodeOf(uid)
      const now = frame.get(uid)
      if (!node || !now || now.interaction === snapshot.interaction) continue
      if (rewritten.has(node) || matches?.(node) === node)
        before.set(uid, { ...snapshot, interaction: now.interaction })
    }
    return before
  }

  /** The user is back at the tab: say where agents edited the page behind it. */
  private welcome(left: Frame, frame: Frame, now: number, silent: boolean) {
    const before = this.withPointerOf(frame, left)
    const waiting = this.backlog.splice(0)
    // Whose these are is known in a moment. They are looked for then.
    this.arrivals.push(...waiting.filter(({ owner }) => owner === null))
    const notices = waiting.filter(({ owner }) => owner !== null)
    const passed = this.passed.take()
    for (const { seq } of notices) this.options.seen(seq)
    const changes = diffFrames(before, frame)
    const away = new Edits()
    for (const notice of notices) away.add(notice, this.hiddenAt, this.url)
    // Without a baseline there is still the text that the edits brought in.
    if (silent && notices.some((notice) => isAgentOwner(notice.owner))) {
      this.arrivals.push(...notices)
      this.greet()
      if (this.edits.open.length === 0) this.rules.close()
      return
    }
    const { salt } = this.witnesses
    const evidence = this.witnesses.evidenceFor(changes, -Infinity, this.stable)
    const idle = !notices.some((notice) => isAgentOwner(notice.owner))
    const noisy = () => this.restless.noisy(changes, now, true)
    const choice = idle
      ? null
      : choose(changes, away.open, salt, evidence, this.ruleHits(changes), noisy())
    this.markPresented(choice?.all ?? [], now)
    if (choice) this.credit(away.open, choice, evidence)
    const isReplaced = replacedBy(notices)
    for (const edit of away.open) {
      if (!isAgentOwner(edit.owner)) continue
      if (this.overlooked(edit) || edit.own) {
        this.ledger.settle(edit.seq, "kept")
        if (edit.own === "maybe") this.lookback.addElsewhere(edit)
      } else if (isReplaced(edit.notice)) this.ledger.settle(edit.seq, "replaced")
      else if (this.absorbed.has(edit.seq))
        this.arrivals.push({ ...edit.notice, owner: edit.owner })
      // Nothing here has to do with it, so it belongs to a page that is not open.
      else this.leave({ ...edit.notice, owner: edit.owner }, edit.page, edit.blind === true)
    }
    this.absorbed.clear()
    if (this.arrivals.length > 0) this.greet()
    if (this.edits.open.length === 0) this.rules.close()
    if (!choice) {
      const reason = idle ? "none of an agent" : "the page looks the same"
      this.options.log(`return: ${notices.length} edits, ${reason}`)
      return
    }
    const { changes: shown, all, total, level } = choice
    this.options.log(`return: ${shown.length} of ${total} places shown, ${level}`)
    // The moment has passed, so this says where and does not replay.
    const label = authorsOf(all, away.open, salt, evidence)
    const authors = new Map(shown.map((change) => [change.uid, label(change)]))
    this.player.play({ changes: shown, label: label(shown[0]!), authors, brief: true })
    const steps = all.map((change) => withSteps(change, passed.get(change.uid) ?? []))
    this.lookback.keep(steps, "certain", label)
  }

  /** Edits that are open at the same time are looked at together. This tells which had a part. */
  private credit(edits: Edit[], choice: Choice, evidence: Map<string, Set<string>>) {
    const { salt } = this.witnesses
    const { all, explained, level } = choice
    const hits = this.ruleHits(all)
    const theirs = edits.filter((edit) => isAgentOwner(edit.owner))
    const isOpen = all.length > explained.length
    for (const edit of edits) edit.shown = level
    for (const edit of theirs) {
      const hit = edit.kind === "style" ? hits : () => false
      const found = choose(explained, [edit], salt, evidence, hit, new Set())
      if (theirs.length === 1 || found?.explained.length) edit.own = "surely"
      else if (isOpen) edit.own ??= "maybe"
    }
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
    const known = new Set(choice?.explained)
    // Something was rewritten, by the user or by the edit.
    const isUnclear = changes.some((change) => evidence.has(change.uid) && !known.has(change))
    if (choice && known.size > 0) this.credit(edits, { ...choice, all: choice.explained }, evidence)
    for (const edit of edits) if (isUnclear && !edit.own) edit.blind = true
    if (!choice || known.size === 0) return
    for (const edit of edits) if (edit.own) this.ledger.settle(edit.seq, "kept")
    this.markPresented(choice.explained, now)
    const { salt } = this.witnesses
    const author = authorsOf(choice.explained, edits, salt, evidence)
    this.lookback.keep(choice.explained, "certain", author)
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
      if (this.connected) {
        this.options.log(`${changes.length} places changed without a file change: ignored`)
        this.suspect(changes, at, now)
      }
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
      for (const entry of found) {
        entry.found()
        this.ledger.settle(entry.edit.seq, "shown")
      }
      revision.changes = []
      this.show({ ...revision, changes: explainedBy(changes, edits) }, edits, new Set(), now)
    }
  }

  /**
   * The page changed on its own accord, and not after an input, soon after an edit that it had
   * not followed. That can be the edit, so it may not be said to belong to another page.
   */
  private suspect(changes: TargetChange[], at: number, now: number) {
    if (this.late.length === 0 || Math.abs(at - this.userAt) < USER_DOUBT) return
    const noisy = this.restless.noisy(changes, now, true)
    const evidence = this.witnesses.evidenceFor(changes, at - LATE_WINDOW, this.stable)
    const calm = changes.filter(({ uid }) => !noisy.has(uid))
    const isRewritten = calm.some(({ uid }) => evidence.has(uid))
    for (const { edit } of this.late)
      if (isRewritten || (edit.kind === "style" && calm.length > 0))
        this.ledger.settle(edit.seq, "lost")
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
    { at, changes, shifts, remade, filling }: Revision,
    edits: Edit[],
    noisy: Set<string>,
    now: number,
  ) {
    if (!edits.some((edit) => isAgentOwner(edit.owner))) {
      for (const edit of edits) edit.spent = true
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
      if (choice) for (const edit of edits) edit.blind = true
      this.options.log(
        `${changes.length} places changed, none in a way the edit explains: not shown`,
      )
      return
    }
    const author = authorsOf(choice.all, edits, salt, evidence)
    const resume = this.player.suspend()
    const { changes: parts, memberOf } = asWholes(choice.all, {
      registry: this.registry,
      born: this.witnesses.bornSince(since),
      gone: this.witnesses.goneSince(since),
      remade,
      revision: this.revision,
    })
    resume()
    const focal = parts.slice(0, MAX_FOCAL)
    // A guess next to a click of the user could be the click.
    const doubtful = choice.level === "visual" && now - this.userAt <= USER_DOUBT
    const label = doubtful ? null : author(choice.changes[0]!)
    const authors = new Map(focal.map((change) => [change.uid, author(memberOf(change))]))
    this.credit(edits, choice, evidence)
    const calm = !this.options.comings() && choice.all.some(comesOrGoes)
    const wanted = (change: TargetChange) => !calm || !comesOrGoes(change)
    // Owned edits are not ticks, however quickly they follow each other.
    for (const change of choice.changes) {
      this.restless.forget(change)
      const known = this.textSince.get(change.uid)
      if (known) known.at = -Infinity
    }
    this.markPresented(choice.all, now)
    const isHidden = document.visibilityState !== "visible"
    const away = isHidden ? "certain" : now - this.presentAt > AWAY ? "unsure" : null
    if (label || isHidden) this.lookback.keep(choice.all, away, author)
    for (const edit of edits)
      if (edit.own && isAgentOwner(edit.owner))
        this.ledger.settle(edit.seq, isHidden ? "kept" : "shown")
    if (isHidden) return this.options.log("the tab was hidden by then: kept as missed")
    const brief = now - at > REWIND_LIMIT
    this.options.log(
      `shown: ${focal.length} of ${parts.length} places, ${choice.level}` +
        `${label ? "" : ", unnamed"}${brief ? ", still" : ""}`,
    )
    const crowd = parts.slice(focal.length).filter(wanted)
    const group: Group = {
      changes: focal.filter(wanted),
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
      if (this.overlooked(edit)) this.ledger.settle(edit.seq, "kept")
      else if (edit.own === "maybe") this.lookback.addElsewhere(edit)
      else if (!edit.own) {
        this.options.log(`edit ${edit.seq}: the page did not change`)
        if (isAgentOwner(edit.owner)) {
          this.ledger.settle(edit.seq, edit.blind || edit.page !== this.url ? "lost" : "elsewhere")
          this.awaitLate(edit)
        }
      }
      this.options.seen(edit.seq)
    }
    if (this.edits.open.length === 0 && this.backlog.length === 0) {
      this.rules.close()
      this.settleRules()
      this.claim()
    }
    this.scheduleExpiry()
  }
}

/** Some of the changes, with what belongs to all of them. */
function only(found: Changes, isWanted: (change: TargetChange) => boolean): Changes {
  const { shifts, remade } = found
  return Object.assign(found.filter(isWanted), { shifts, remade })
}

/** Takes an element out of a frame, and what is inside it as well if asked to. */
function removeWithin(frame: Frame, uid: string, deep: boolean) {
  frame.delete(uid)
  if (!deep) return
  for (const inner of frame.values())
    if (inner.ancestor === uid) removeWithin(frame, inner.uid, true)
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

/** The first places, and beyond them one for every edit that has none yet. */
function oneForEach<T extends { notice: Notice }>(places: T[]): T[] {
  const had = new Set<Notice>()
  return places.filter(({ notice }, i) => {
    const isWanted = i < MAX_FOCAL || !had.has(notice)
    had.add(notice)
    return isWanted
  })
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
