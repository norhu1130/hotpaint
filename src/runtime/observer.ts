import {
  fingerprint,
  normalizeText,
  isAgentOwner,
  textToken,
  wordToken,
  type Notice,
  type Owner,
} from "../shared/protocol"
import type { Group, Player } from "../overlay/queue"
import type { MissedOffer } from "../overlay/root"
import { diffFrames, foldChange, onlyDigitsDiffer } from "./diff"
import { authorOf, choose, Edits, LATE_WINDOW, MAX_FOCAL, RENDER_WINDOW, type Edit } from "./edits"
import { matchFrames } from "./matcher"
import { isMissedEdit, Missed, rebase } from "./missed"
import { Restless } from "./noise"
import { hasFiniteAnimation, isExcluded, ownText, Registry, toViewport } from "./snapshot"
import { changedSelectors, readRules, ruleMatcher } from "./rules"
import { Tour } from "./tour"
import type { Frame, Shift, TargetChange } from "./types"

const QUIET = 120
const MAX_QUIET = 600
const MAX_SETTLE = 1500
/** The same without an edit, and the pause after it when the page would not stand still. */
const IDLE_SETTLE = 200
const IDLE_PAUSE = 1000
/** How soon after its cue began an element that is made anew takes the cue over. */
const REMOUNT = 400
const SAMPLES = [150, 450, 900, 1800, 3200]
const USER_WINDOW = 500
const USER_DOUBT = 1500
const NAVIGATION_WINDOW = 1000
/** Without any input for this long, nobody may be looking at a page that is in view. */
const AWAY = 120_000
const RING = 8
/** How long the contents of a page that was just entered may take to arrive. */
const ARRIVAL = 8000
const MAX_ELSEWHERE = 50
const STORAGE_KEY = "hotpaint:missed"
/** Past this age, replaying an edit would visibly rewind a page the user has already read. */
const REWIND_LIMIT = 600

/** A number that stood still this long is content, not a running counter. */
const STEADY = 3000
/** A page this young may have been reloaded by the very edit it is told about. */
const FRESH_PAGE = 5000
const MAX_EVIDENCE = 500
/** How long the earlier value of a rewritten text node is kept. */
const OLD_TEXT = 5000

/** An element that was rewritten, and fingerprints of the words that came and went. */
type Witness = { element: Element; at: number; tokens: Set<string> }

/** An edit that changed nothing on the page that was open: only its new words are known. */
type Elsewhere = { owner: string; page: string; added: string[] }

type Revision = { at: number; changes: TargetChange[]; counters: Set<string>; shifts: Shift[] }

type Labels = (change: TargetChange) => string

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

/** Watches the page, turns settled differences into changes and hands them to the player. */
export class Observer {
  private registry = new Registry(() => this.invalidate("layout"))
  private edits = new Edits()
  private witnesses: Witness[] = []
  /** Elements that came to the page, for those that came where nobody could see them. */
  private born: { element: Element; at: number }[] = []
  /** When the change of an element was last shown. */
  private presented = new Map<string, number>()
  private elsewhere: Elsewhere[] = []
  /** Until when a page that was just entered is searched for the edits made to it before. */
  private arrivingUntil = -Infinity
  /** Somebody is back, and is offered what may have been missed. */
  private offering = false
  /** What a text node said before the page rewrote it. Never leaves the page. */
  private oldTexts = new WeakMap<Node, { text: string; at: number }>()
  /** Style rules as they were before the first open edit. */
  private rulesBefore: Map<string, string> | null = null
  /** The rules when no edit was open, for an edit that the page shows before it is announced. */
  private settledRules: Map<string, string> | null = null
  private stylesChanged = true
  /** Changes that arrived while the tab could not be seen. */
  private backlog: Notice[] = []
  /** Changes that a page learns about after it was loaded. */
  private arrivals: Notice[] = []
  private readyAt = 0
  /** Key for the fingerprints, from the bridge. */
  private salt = ""
  private stable: Frame = new Map()
  private ring: Revision[] = []
  private revision = 0
  private ready = false
  private disposed = false
  private settling = false
  /** A real DOM or stylesheet mutation is waiting to be settled. */
  private dirty = false
  private structureChanged = true
  /** Elements whose own style was written. That concerns them alone. */
  private restyled = new Set<Element>()
  /** A page that moves all the time is measured again only then, unless there is an edit. */
  private restUntil = 0
  /** The cue that began last. */
  private latest: { at: number; group: Group } | null = null
  private firstMutation = 0
  private lastMutation = 0
  private measuredAt = 0
  private rebaseline = false
  /** The baseline is of another page. */
  private moved = false
  private quietTimer = 0
  private expiryTimer = 0
  private sampleTimers = new Set<number>()
  private userAt = -Infinity
  private returning = false
  private hiddenAt = 0
  /** Last sign of a person at this page, a mere pointer move included. */
  private presentAt = performance.now()
  private missed = new Missed()
  /** Hotpaint itself scrolls to a missed edit. */
  private guiding = false
  readonly tour = new Tour({
    next: () => this.playMissed(),
    idle: () => this.player.idle(),
    busy: () => this.edits.open.some((edit) => !edit.shown),
    changed: () => this.offer(),
  })
  private suppressUntil = 0
  private restless = new Restless()
  private textSince = new Map<string, { text: string; at: number }>()
  private url = location.pathname + location.search
  private listeners = new AbortController()
  private mutations = new MutationObserver((records) => this.onMutations(records))

  /** With a live bridge, changes without an operation stay silent. */
  connected = false

  /**
   * `log` receives one line for every decision, so that a missing cue can be explained.
   * `seen` is told which changes are dealt with and need not be sent again.
   */
  constructor(
    private player: Player,
    private log: (line: string) => void = () => {},
    private seen: (seq: number) => void = () => {},
    /** Started by taking the pause away, not by loading the page. */
    private resumed = false,
    /** Told which missed edits can be looked at. */
    private onMissed: (offer: MissedOffer) => void = () => {},
  ) {
    player.resolve = (uid) => this.registry.node(uid)
    player.oldText = (node) => {
      const known = this.oldTexts.get(node)
      return known && performance.now() - known.at < OLD_TEXT ? known.text : undefined
    }
  }

  async start() {
    this.listen()
    this.mutations.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      characterDataOldValue: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ["class", "style", "href", "src", "disabled", "hidden"],
    })
    this.reset()
  }

  dispose() {
    this.disposed = true
    this.tour.stop()
    this.listeners.abort()
    this.mutations.disconnect()
    this.registry.dispose()
    clearTimeout(this.quietTimer)
    clearTimeout(this.expiryTimer)
    this.clearSamples()
    this.player.cancel()
    this.dismissMissed()
  }

  /** The bridge is there. Its key also tells whether what is stored belongs to this run. */
  meet(salt: string) {
    const first = this.salt === ""
    this.salt = salt
    if (!first) return
    try {
      const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") as {
        salt?: string
        missed?: unknown[]
        elsewhere?: Elsewhere[]
      } | null
      if (saved?.salt !== salt) return
      this.missed.restore((saved.missed ?? []).filter(isMissedEdit))
      this.elsewhere = [...(saved.elsewhere ?? []), ...this.elsewhere]
      this.arrivingUntil = performance.now() + ARRIVAL
      if (this.ready) this.arrive()
      this.offer()
    } catch {
      // Without storage a reload forgets what was missed.
    }
  }

  /** Keep the offer and what a reload needs in step with the list. */
  private offer() {
    const { certain, unsure } = this.missed.count(this.url)
    if (unsure === 0) this.offering = false
    this.onMissed({
      count: certain + (this.offering ? unsure : 0),
      certain: certain > 0,
      touring: this.tour.active,
    })
    if (this.salt === "") return
    try {
      const missed = this.missed.save()
      if (missed.length === 0 && this.elsewhere.length === 0) sessionStorage.removeItem(STORAGE_KEY)
      else
        sessionStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ salt: this.salt, missed, elsewhere: this.elsewhere }),
        )
    } catch {
      // Blocked or full. The list then lasts until the next load.
    }
  }

  /** Bring up to date what waits for a look, and keep what may not have been seen. */
  private keep(changes: TargetChange[], away: "certain" | "unsure" | null, label: Labels) {
    for (const change of changes)
      if (away === null) this.missed.update(change)
      else {
        const certain = away === "certain"
        this.missed.add({ change, label: label(change), page: this.url, certain })
      }
    this.offer()
  }

  /**
   * Somebody is at the page. If it was left alone for long, they may have watched or not, so
   * the edits of that time are offered until they are played or dismissed.
   */
  private present() {
    this.presentAt = performance.now()
    if (this.offering || this.missed.count(this.url).unsure === 0) return
    this.offering = true
    this.offer()
  }

  dismissMissed() {
    this.tour.stop()
    this.missed.clear()
    this.offer()
  }

  /**
   * What an edit changed where it could not be seen: below or above the part of the page in
   * view. The page itself says so, by the words and class names it rewrote and the elements
   * it added.
   */
  private overlooked(edit: Edit): boolean {
    if (!isAgentOwner(edit.owner)) return false
    const since = edit.receivedAt - LATE_WINDOW
    const outside = this.registry.outOfView()
    if (outside.length === 0) return false
    const hit = new Set<Element>()
    /** The followed element that stands for one that was touched. */
    const mark = (touched: Element) => {
      const element =
        outside.find((candidate) => candidate === touched) ??
        outside.find((candidate) => touched.contains(candidate)) ??
        outside.find((candidate) => candidate.contains(touched))
      if (element) hit.add(element)
    }
    const { salt } = this
    const wasShown = (element: Element) => {
      const uid = this.registry.find(element)
      return uid !== undefined && (this.presented.get(uid) ?? -Infinity) >= since
    }
    const rewritten = this.witnesses.filter(({ at, element }) => at >= since && element.isConnected)
    // The same change in view was enough: nobody misses the other ninety rows of a table.
    const seen = new Set(
      rewritten.flatMap(({ element, tokens }) => (wasShown(element) ? [...tokens] : [])),
    )
    for (const element of this.registry.all())
      if (wasShown(element)) seen.add(fingerprint(salt, textToken(ownText(element))))
    const news = (token: string) => edit.tokens.has(token) && !seen.has(token)
    for (const { element, tokens } of rewritten) if ([...tokens].some(news)) mark(element)
    const born = this.born.filter(({ element, at }) => at >= since && element.isConnected)
    for (const element of outside) {
      const text = ownText(element)
      if (text === "" || !born.some(({ element: root }) => root.contains(element))) continue
      const token = fingerprint(salt, textToken(text))
      if (edit.added.has(token) && !seen.has(token)) hit.add(element)
    }
    if (edit.kind === "style" && !edit.shown && this.rulesBefore) {
      const selectors = changedSelectors(this.rulesBefore, readRules())
      const matches = ruleMatcher(selectors, this.registry.all())
      if (selectors.length > 0)
        for (const element of outside) if (matches(element) === element) hit.add(element)
    }
    const fresh = [...hit].filter((element) => {
      if (wasShown(element)) return false
      // What contains another one of them speaks for it.
      return ![...hit].some((other) => other !== element && other.contains(element))
    })
    for (const element of fresh.slice(0, MAX_FOCAL)) this.pointOut(element, edit.owner)
    if (fresh.length > 0) {
      this.log(`edit ${edit.seq}: ${fresh.length} places outside of the view, kept as missed`)
      this.offer()
    }
    return hit.size > 0
  }

  /** Keep a place whose change was not measured. Its old words may still be known. */
  private pointOut(element: Element, label: string) {
    const after = this.registry.measure(element, this.revision)
    const { uid } = after
    const old = normalizeText(
      [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => this.player.oldText(node as Text) ?? node.nodeValue ?? "")
        .join(""),
    )
    const replay = old !== "" && old !== after.text
    this.missed.add({
      change: {
        uid,
        before: replay ? { ...after, text: old } : after,
        after,
        actions: replay
          ? [{ kind: "text", uid, before: old, after: after.text }]
          : [{ kind: "appear", uid }],
      },
      label,
      page: this.url,
      certain: true,
      still: !replay,
    })
  }

  /** On a page that was just entered: find the words that edits brought to it before. */
  private arrive() {
    if (performance.now() > this.arrivingUntil) return
    this.missed.relink(this.url, (known) => {
      const element = this.registry.locate(known)
      return element && this.registry.measure(element, this.revision).uid
    })
    const waiting = this.elsewhere.filter(({ page }) => page !== this.url)
    if (waiting.length === 0) return
    const found: { element: Element; owner: string }[] = []
    const texts = this.registry.all().flatMap((element) => {
      const text = ownText(element)
      return text === "" || element.getClientRects().length === 0
        ? []
        : [{ element, token: fingerprint(this.salt, textToken(text)) }]
    })
    for (const edit of waiting) {
      const added = new Set(edit.added)
      const places = texts.filter(({ token }) => added.has(token)).slice(0, MAX_FOCAL)
      if (places.length === 0) continue
      this.elsewhere = this.elsewhere.filter((other) => other !== edit)
      for (const { element } of places) found.push({ element, owner: edit.owner })
    }
    if (found.length === 0) return
    for (const { element, owner } of found) this.pointOut(element, owner)
    this.log(`${found.length} places carry text of edits made while another page was open`)
    this.offer()
  }

  private remote(edit: { owner: Owner | null; page: string; added: Iterable<string> }) {
    if (!isAgentOwner(edit.owner)) return
    const added = [...edit.added]
    if (added.length === 0) return
    const entry = { owner: edit.owner, page: edit.page, added }
    this.elsewhere = [...this.elsewhere, entry].slice(-MAX_ELSEWHERE)
    if (edit.page !== this.url) this.arrive()
    this.offer()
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
      for (let edit = this.missed.take(this.url); edit; edit = this.missed.take(this.url)) {
        const { change } = edit
        const gone = change.actions.find((action) => action.kind === "leave")
        if (gone?.kind === "leave") {
          const { y, height } = toViewport(gone.rect)
          if (y < 0 || y + height > window.innerHeight)
            window.scrollBy({ top: y + height / 2 - window.innerHeight / 2, behavior: "instant" })
        }
        const element = gone ? undefined : this.registry.locate(change.after)
        // The element is not on this page any more, so there is nothing to point at.
        if (!gone && !element?.getClientRects().length) continue
        if (element && element !== document.body) {
          const box = element.getBoundingClientRect()
          if (box.top < 0 || box.bottom > window.innerHeight)
            element.scrollIntoView({ block: "center", behavior: "instant" })
        }
        // The scroll event comes with the next frame and must not end the cue.
        await nextFrame()
        await nextFrame()
        if (this.disposed) return false
        this.reset()
        const { change: now, still: outdated } = element
          ? rebase(change, this.registry.measure(element, this.revision))
          : { change, still: false }
        const still = outdated || edit.still === true
        this.log(`missed edit shown${outdated ? ", still: it changed again since" : ""}`)
        this.player.play({ changes: [now], label: edit.label, brief: still })
        return true
      }
      return false
    } finally {
      this.guiding = false
      if (!this.disposed) this.offer()
    }
  }

  /** A UI file changed on disk. The page is expected to follow. */
  notice(notice: Notice, replayed: boolean) {
    const now = performance.now()
    if (replayed && this.resumed) {
      // Pausing means not being shown these, also not afterwards.
      this.log(`edit ${notice.seq}: made while paused, not shown`)
      this.seen(notice.seq)
      return
    }
    if (replayed) {
      // Sent again because this page never dealt with it: it was reloading or not connected.
      if (!this.ready || now - this.readyAt < FRESH_PAGE) {
        this.arrivals.push(notice)
        if (this.ready) this.greet()
      } else {
        this.log(`edit ${notice.seq}: missed while disconnected`)
        this.seen(notice.seq)
      }
      return
    }
    // The page can be faster than the notice, by less than a frame most of the time.
    const early = this.dirty && this.stylesChanged ? this.settledRules : null
    this.rulesBefore ??= early ?? readRules()
    if (document.visibilityState !== "visible") {
      this.backlog.push(notice)
      this.log(`edit ${notice.seq}: tab is hidden, kept for the return`)
      return
    }
    // Absorb unrelated drift so the before state is the one the edit starts from.
    if (this.ready && !this.dirty && !this.settling) this.baseline()
    this.edits.add(notice, now, this.url)
    this.log(`edit ${notice.seq}: ${notice.kind} file changed, owner ${notice.owner ?? "pending"}`)
    if (this.dirty) this.hurry()
    this.claim()
    this.clearSamples()
    for (const delay of SAMPLES) {
      const timer = window.setTimeout(() => {
        this.sampleTimers.delete(timer)
        if (this.edits.open.length > 0) this.invalidate("sample")
      }, delay)
      this.sampleTimers.add(timer)
    }
    this.scheduleExpiry()
  }

  /** The bridge has decided whose a change is. */
  owner(seq: number, owner: Owner) {
    this.edits.setOwner(seq, owner)
    for (const notice of [...this.backlog, ...this.arrivals])
      if (notice.seq === seq) notice.owner = owner
    this.log(`edit ${seq}: owner ${owner}`)
    this.claim()
    if (this.ready && this.arrivals.length > 0) this.greet()
  }

  /** The bridge went away. Nothing pending may be claimed by a later run. */
  disconnect() {
    this.connected = false
    this.edits.clear()
    this.rulesBefore = null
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
    const url = location.pathname + location.search
    if (this.backlog.length === 0 || !this.ready || url !== this.url) {
      const page = this.url
      for (const notice of this.backlog.splice(0)) {
        this.seen(notice.seq)
        this.remote({ ...notice, page })
      }
      this.checkRoute()
      return this.reset()
    }
    this.player.cancel()
    this.ring = []
    this.returning = true
    this.structureChanged = true
    this.schedule(QUIET)
  }

  /**
   * A page that was reloaded has no memory of how it looked. What it can still do is find
   * the texts that the edits brought in.
   */
  private greet() {
    const notices = this.arrivals.filter((notice) => notice.owner !== null)
    if (notices.length < this.arrivals.length) return
    this.arrivals = []
    for (const { seq } of notices) this.seen(seq)
    const theirs = notices.filter((notice) => isAgentOwner(notice.owner)).reverse()
    if (theirs.length === 0) return
    /** The last of them whose new text this is. */
    const authorOf = (text: string) => {
      const token = text === "" ? "" : fingerprint(this.salt, textToken(text))
      return theirs.find((notice) => notice.added.includes(token))
    }
    const authors = new Map<string, string>()
    const explained = new Set<Notice>()
    const found = [...this.stable.values()].filter(({ uid, text }) => {
      const notice = authorOf(text)
      if (!notice) return false
      explained.add(notice)
      authors.set(uid, notice.owner!)
      return true
    })
    let below = 0
    for (const element of this.registry.outOfView()) {
      const notice = authorOf(ownText(element))
      if (!notice) continue
      explained.add(notice)
      if (below++ < MAX_FOCAL) this.pointOut(element, notice.owner!)
    }
    for (const notice of theirs)
      if (!explained.has(notice)) this.remote({ ...notice, page: this.url })
    this.offer()
    this.log(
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

  /** Remember what was rewritten, to tell the cause of a change from its consequences. */
  private witness(record: MutationRecord, element: Element) {
    if (this.salt === "") return
    const tokens = new Set<string>()
    const mark = (token: string) => tokens.add(fingerprint(this.salt, token))
    if (record.type === "characterData") {
      // Several rewrites in a row began with the oldest value.
      const now = performance.now()
      const known = this.oldTexts.get(record.target)
      if (record.oldValue !== null && (!known || now - known.at >= OLD_TEXT))
        this.oldTexts.set(record.target, { text: record.oldValue, at: now })
      mark(textToken(record.oldValue ?? ""))
      mark(textToken((record.target as CharacterData).data))
    } else if (record.type === "attributes") {
      if (record.attributeName === "class") {
        const words = (value: string | null) => new Set((value ?? "").split(/\s+/).filter(Boolean))
        const [old, now] = [words(record.oldValue), words(element.getAttribute("class"))]
        for (const word of old) if (!now.has(word)) mark(wordToken(word))
        for (const word of now) if (!old.has(word)) mark(wordToken(word))
      }
    } else {
      for (const node of record.addedNodes)
        if (node instanceof Element && !isForeign(node))
          this.born.push({ element: node, at: performance.now() })
      if (this.born.length > MAX_EVIDENCE) this.born.splice(0, this.born.length - MAX_EVIDENCE)
      const texts = [...record.addedNodes, ...record.removedNodes].filter(
        (node): node is Text => node.nodeType === Node.TEXT_NODE,
      )
      // New or lost child elements are changes of their own, not of their parent.
      if (texts.length === 0) return
      for (const node of texts) mark(textToken(node.data))
    }
    this.witnesses.push({ element, at: performance.now(), tokens })
    if (this.witnesses.length > MAX_EVIDENCE) this.witnesses.shift()
  }

  /**
   * What is known about each change. A rewritten element that is not followed itself speaks
   * for the followed elements inside it if it is a plain wrapper, and otherwise for the
   * closest followed element around it, as a shape does for its drawing.
   */
  private evidenceFor(changes: TargetChange[], since: number): Map<string, Set<string>> {
    const evidence = new Map<string, Set<string>>()
    const add = (uid: string, tokens: Set<string>) => {
      const known = evidence.get(uid) ?? new Set<string>()
      for (const token of tokens) known.add(token)
      evidence.set(uid, known)
    }
    const nodes = changes.map((change) => [change.uid, this.registry.node(change.uid)] as const)
    for (const { element, at, tokens } of this.witnesses) {
      if (at < since) continue
      const uid = this.registry.find(element)
      if (uid && this.stable.has(uid)) {
        add(uid, tokens)
        continue
      }
      const inside = nodes.filter(([, node]) => node && element.contains(node))
      for (const [inner] of inside) add(inner, tokens)
      if (inside.length > 0) continue
      for (let outer = element.parentElement; outer && outer !== document.body;) {
        const around = this.registry.find(outer)
        if (around && this.stable.has(around)) {
          add(around, tokens)
          break
        }
        outer = outer.parentElement
      }
    }
    return evidence
  }

  /**
   * Tells whether a style rule that changed since the edit applies to a target, or to a
   * wrapper around it that is not shown as a change itself.
   */
  private ruleHits(changes: TargetChange[]): (uid: string) => boolean {
    if (!this.rulesBefore) return () => false
    const selectors = changedSelectors(this.rulesBefore, readRules())
    if (selectors.length === 0) return () => false
    const elements = [...this.stable.keys()].flatMap((uid) => this.registry.node(uid) ?? [])
    const matches = ruleMatcher(selectors, elements)
    const changed = new Set(changes.map((change) => this.registry.node(change.uid)))
    return (uid) => {
      const node = this.registry.node(uid)
      if (node === undefined || node === document.body) return false
      const ruled = matches(node)
      return ruled !== null && (ruled === node || !changed.has(ruled))
    }
  }

  private checkRoute() {
    const url = location.pathname + location.search
    if (url === this.url) return
    this.url = url
    this.moved = true
    this.tour.stop()
    this.suppressUntil = performance.now() + NAVIGATION_WINDOW
    this.arrivingUntil = performance.now() + ARRIVAL
    this.offer()
    this.reset()
  }

  private onMutations(records: MutationRecord[]) {
    let relevant = false
    for (const record of records) {
      const target =
        record.target instanceof Element ? record.target : (record.target.parentElement ?? null)
      if (!target) continue
      if (!isForeign(target) && !target.closest("hotpaint-overlay,head"))
        this.witness(record, target)
      if (record.type === "childList") {
        const nodes = [...record.addedNodes, ...record.removedNodes]
        if (nodes.every(isForeign)) continue
        if (target.matches("style")) {
          // Next.js swaps the element of a stylesheet, Vite writes new text into it.
          this.structureChanged = true
          this.stylesChanged = true
        } else if (target.closest("head")) {
          // Stylesheet swaps are how CSS edits arrive. Titles and scripts are irrelevant.
          if (!nodes.some((node) => node instanceof Element && node.matches("link,style"))) continue
          // New styles can give a plain box a background, which makes it a target.
          this.structureChanged = true
          this.stylesChanged = true
        } else {
          if (isExcluded(target)) continue
          this.structureChanged = true
        }
      } else if (target.closest("head")) {
        if (!target.matches("link,style")) continue
        this.structureChanged = true
        this.stylesChanged = true
      } else if (isExcluded(target)) continue
      else if (record.type === "attributes") {
        // A custom property reaches what is inside as well.
        const alone =
          record.attributeName === "style" && !/--/.test(target.getAttribute("style") ?? "")
        if (alone) this.restyled.add(target)
        else this.structureChanged = true
      }
      relevant = true
    }
    if (!relevant) return
    this.checkRoute()
    this.invalidate("dom")
    this.hurry()
    const links = records.flatMap(({ type, target, addedNodes }) =>
      type === "childList" ? [...addedNodes] : [target],
    )
    for (const link of new Set(links))
      if (link instanceof HTMLLinkElement && link.relList.contains("stylesheet")) this.expect(link)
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
      this.structureChanged = true
      this.stylesChanged = true
      this.invalidate("dom")
      this.hurry()
    }
    // One that came from the cache has been measured already.
    if (!sheet || link.href !== sheet.href) requestAnimationFrame(look)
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
        this.log("the page changed before the owner was known: the cue starts a moment late")
      return
    }
    // A measurement that is under way does not matter: it will find nothing new after this.
    if (!this.connected || !this.ready || this.rebaseline || this.returning) return
    if (document.visibilityState !== "visible" || performance.now() < this.suppressUntil) return
    this.commit(this.capture())
  }

  private invalidate(cause: "dom" | "layout" | "sample") {
    const now = performance.now()
    if (cause === "dom") {
      if (!this.dirty) this.firstMutation = now
      this.dirty = true
      this.lastMutation = now
    } else if (cause === "layout" && !this.dirty && this.ready) {
      // Size changes without a mutation are font loads, images and the like.
      if (this.edits.open.length === 0) this.rebaseline = true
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
    if (this.edits.open.length === 0) delay = Math.max(delay, this.restUntil - performance.now())
    this.quietTimer = window.setTimeout(() => void this.settle(), delay)
  }

  private async settle() {
    if (this.settling || document.visibilityState !== "visible") return
    this.settling = true
    try {
      const started = performance.now()
      const idle = this.ready && !this.returning && !this.rebaseline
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
        (idle && this.edits.open.length === 0 ? IDLE_SETTLE : MAX_SETTLE)
      )
      this.restUntil = still ? 0 : performance.now() + IDLE_PAUSE
      this.commit(next)
      this.settleRules()
    } finally {
      this.settling = false
      // Mutations that landed while measuring still need their own quiet window.
      if (this.dirty || this.rebaseline) this.schedule(QUIET)
    }
  }

  private capture(): Frame {
    // A cue may be holding an element in its old look. What counts is the page itself.
    const resume = this.player.suspend()
    try {
      const { restyled } = this
      if (
        this.structureChanged ||
        [...restyled].some((element) => this.registry.isStale(element))
      ) {
        this.structureChanged = false
        this.registry.refresh()
      }
      restyled.clear()
      this.measuredAt = performance.now()
      return this.registry.capture(this.revision)
    } finally {
      resume()
    }
  }

  /** Reading every rule takes a moment, so it is done only after a stylesheet changed. */
  private settleRules() {
    if (!this.stylesChanged || this.dirty || this.edits.open.length > 0) return
    this.stylesChanged = false
    this.settledRules = readRules()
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
    const comparable = this.ready && !this.moved
    this.moved = false
    this.rebaseline = false
    if (!this.ready) this.readyAt = now
    if (returning) {
      const notices = this.backlog.splice(0)
      for (const { seq } of notices) this.seen(seq)
      this.remember(frame, now)
      this.ready = true
      const changes = diffFrames(before, frame)
      const hits = this.ruleHits(changes)
      const away = new Edits()
      for (const notice of notices) away.add(notice, this.hiddenAt, this.url)
      const evidence = this.evidenceFor(changes, -Infinity)
      const label = (change: TargetChange) => authorOf(change, away.open, this.salt, evidence)!
      const idle = silent || !notices.some((notice) => isAgentOwner(notice.owner))
      const choice = idle
        ? null
        : choose(
            changes,
            away.open,
            this.salt,
            evidence,
            hits,
            this.restless.noisy(changes, now, true),
          )
      for (const { uid } of choice?.all ?? []) this.presented.set(uid, now)
      let outside = false
      for (const edit of away.open) if (this.overlooked(edit)) outside = true
      // Nothing here has to do with them, so they belong to a page that is not open.
      if (!choice && !outside) for (const edit of away.open) this.remote(edit)
      if (this.edits.open.length === 0) this.rulesBefore = null
      if (idle) {
        this.log(`return: ${notices.length} edits, none of an agent or nothing to compare`)
        return
      }
      this.log(
        choice
          ? `return: ${choice.changes.length} of ${choice.total} places shown, ${choice.level}`
          : `return: ${notices.length} edits, the page looks the same`,
      )
      // The moment has passed, so this says where and does not replay.
      if (!choice) return
      const { changes: shown, all } = choice
      const authors = new Map(shown.map((change) => [change.uid, label(change)]))
      this.player.play({ changes: shown, label: label(shown[0]!), authors, brief: true })
      this.keep(all, "certain", label)
      return
    }
    this.ready = true
    const since = this.textSince
    this.remember(frame, now)
    this.arrive()
    if (this.arrivals.length > 0) this.greet()
    if (silent) {
      if (comparable) this.salvage(before, frame, now)
      return
    }

    this.rejoin(before, frame, now)
    const found = diffFrames(before, frame)
    const shifts = found.shifts ?? []
    let changes: TargetChange[] = found
    this.restless.record(changes, now, this.edits.open.length > 0)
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
    this.ring.push({ at: now, changes, counters, shifts })
    if (this.ring.length > RING) this.ring.shift()
    this.claim()
  }

  /**
   * Svelte first writes the new styles of a component and then makes its elements anew. The
   * cue for the styles has just begun by then, on elements that are gone. It starts over on
   * those that took their place.
   */
  private rejoin(before: Frame, frame: Frame, now: number) {
    const cue = this.latest
    if (!cue || now - cue.at > REMOUNT) return
    const { changes, shifts = [], authors } = cue.group
    if (!changes.some(({ uid }) => before.has(uid) && !this.registry.node(uid))) return
    const pairs = new Map(matchFrames(before, frame).pairs.map((pair) => [pair.before.uid, pair]))
    const heir = (uid: string) => pairs.get(uid)?.after.uid ?? uid
    if (!this.player.retract(new Set(changes.map(({ uid }) => uid)))) return
    const group: Group = {
      ...cue.group,
      changes: changes.map((change) => ({
        ...change,
        uid: heir(change.uid),
        after: pairs.get(change.uid)?.after ?? change.after,
        actions: change.actions.map((action) => ({ ...action, uid: heir(action.uid) })),
      })),
      authors: authors && new Map([...authors].map(([uid, author]) => [heir(uid), author])),
      shifts: shifts.map((shift) => ({
        ...shift,
        uid: heir(shift.uid),
        ancestor: shift.ancestor && heir(shift.ancestor),
      })),
    }
    for (const { uid } of group.changes) this.presented.set(uid, now)
    // A second remount counts from the same moment, so this cannot go on forever.
    this.latest = { at: cue.at, group }
    this.log("the elements of the cue were made anew: it starts over on the new ones")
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
    const evidence = this.evidenceFor(changes, since)
    const hits = this.ruleHits(changes)
    const choice = choose(changes, edits, this.salt, evidence, hits, new Set())
    if (!choice || choice.explained.length === 0) return
    for (const edit of edits) edit.shown = choice.level
    for (const { uid } of choice.explained) this.presented.set(uid, now)
    this.keep(choice.explained, "certain", (change) =>
      authorOf(change, edits, this.salt, evidence)!,
    )
    this.log(`${choice.explained.length} places changed while you were busy, kept as missed`)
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
    this.ring = this.ring.filter(({ at, changes }) => {
      if (changes.length === 0) return false
      if (now - at <= fresh) return true
      if (this.connected)
        this.log(`${changes.length} places changed without a file change: ignored`)
      return false
    })
    for (const revision of this.ring) {
      const noisy = new Set([
        ...this.restless.noisy(revision.changes, now, this.connected),
        ...revision.counters,
      ])
      if (!this.connected) {
        // Without a bridge nobody says what an edit is. Content that comes and goes is
        // the app at work.
        const changes = revision.changes.filter(
          (change) => !noisy.has(change.uid) && !comesOrGoes(change),
        )
        revision.changes = []
        this.player.play({ changes: changes.slice(0, 3), label: null, brief: true })
        continue
      }
      // The notice of a file change is on its way, or its owner is.
      if (edits.length === 0 || edits.some((edit) => edit.owner === null)) continue
      const changes = revision.changes
      revision.changes = []
      if (!edits.some((edit) => isAgentOwner(edit.owner))) {
        this.log(`${changes.length} places changed after your own edit: not shown`)
        continue
      }
      const since = Math.min(...edits.map((edit) => edit.receivedAt)) - LATE_WINDOW
      const hits = this.ruleHits(changes)
      const evidence = this.evidenceFor(changes, since)
      const choice = choose(changes, edits, this.salt, evidence, hits, noisy)
      if (!choice) {
        this.log(`${changes.length} places changed, none in a way the edit explains: not shown`)
        continue
      }
      // A guess next to a click of the user could be the click.
      const author = (change: TargetChange) => authorOf(change, edits, this.salt, evidence)!
      const doubtful = choice.level === "visual" && now - this.userAt <= USER_DOUBT
      const label = doubtful ? null : author(choice.changes[0]!)
      const authors = new Map(choice.changes.map((change) => [change.uid, author(change)]))
      for (const edit of edits) edit.shown = choice.level
      // Owned edits are not ticks, however quickly they follow each other.
      for (const change of choice.changes) {
        this.restless.forget(change)
        const known = this.textSince.get(change.uid)
        if (known) known.at = -Infinity
      }
      const brief = now - revision.at > REWIND_LIMIT
      for (const { uid } of choice.all) this.presented.set(uid, now)
      if (label) this.keep(choice.all, now - this.presentAt > AWAY ? "unsure" : null, author)
      this.log(
        `shown: ${choice.changes.length} of ${choice.total} places, ${choice.level}` +
          `${label ? "" : ", unnamed"}${brief ? ", still" : ""}`,
      )
      const group = { changes: choice.changes, label, authors, brief, shifts: revision.shifts }
      this.latest = { at: now, group }
      this.player.play(group)
    }
    this.ring = this.ring.filter(({ changes }) => changes.length > 0)
  }

  private scheduleExpiry() {
    clearTimeout(this.expiryTimer)
    const edits = this.edits.open
    if (edits.length === 0) return
    const next = Math.min(...edits.map((edit) => edit.deadline)) - performance.now()
    this.expiryTimer = window.setTimeout(
      () => {
        for (const edit of this.edits.expire(performance.now())) {
          if (!this.overlooked(edit) && !edit.shown) {
            this.log(`edit ${edit.seq}: the page did not change`)
            this.remote(edit)
          }
          this.seen(edit.seq)
        }
        if (this.edits.open.length === 0) {
          this.rulesBefore = null
          this.settleRules()
          this.claim()
        }
        this.scheduleExpiry()
      },
      Math.max(0, next) + 1,
    )
  }
}

const isCounter = (change: TargetChange) =>
  change.actions.every(
    (action) => action.kind === "text" && onlyDigitsDiffer(action.before, action.after),
  )

const comesOrGoes = (change: TargetChange) =>
  change.actions.every((action) => action.kind === "appear" || action.kind === "leave")

const isForeign = (node: Node) =>
  node instanceof Element &&
  node.matches("hotpaint-overlay,nextjs-portal,next-route-announcer,vite-error-overlay,script")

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
