import { fingerprint, textToken, wordToken, type Notice, type Owner } from "../shared/protocol"
import type { Player } from "../overlay/queue"
import { diffFrames, foldChange, onlyDigitsDiffer } from "./diff"
import { choose, Edits, LATE_WINDOW, MAX_FOCAL, RENDER_WINDOW } from "./edits"
import { Restless } from "./noise"
import { hasFiniteAnimation, isExcluded, Registry } from "./snapshot"
import { changedSelectors, readRules, ruleMatcher } from "./rules"
import type { Frame, Shift, TargetChange } from "./types"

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
/** A page this young may have been reloaded by the very edit it is told about. */
const FRESH_PAGE = 5000
const MAX_EVIDENCE = 500
/** How long the earlier value of a rewritten text node is kept. */
const OLD_TEXT = 5000

/** An element that was rewritten, and fingerprints of the words that came and went. */
type Witness = { element: Element; at: number; tokens: Set<string> }

type Revision = { at: number; changes: TargetChange[]; counters: Set<string>; shifts: Shift[] }

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

/** Watches the page, turns settled differences into changes and hands them to the player. */
export class Observer {
  private registry = new Registry(() => this.invalidate("layout"))
  private edits = new Edits()
  private witnesses: Witness[] = []
  /** What a text node said before the page rewrote it. Never leaves the page. */
  private oldTexts = new WeakMap<Node, { text: string; at: number }>()
  /** Style rules as they were before the first open edit. */
  private rulesBefore: Map<string, string> | null = null
  /** Changes that arrived while the tab could not be seen. */
  private backlog: Notice[] = []
  /** Changes that a page learns about after it was loaded. */
  private arrivals: Notice[] = []
  private readyAt = 0
  /** Key for the fingerprints, from the bridge. */
  salt = ""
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
  private returning = false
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
    this.listeners.abort()
    this.mutations.disconnect()
    this.registry.dispose()
    clearTimeout(this.quietTimer)
    clearTimeout(this.expiryTimer)
    this.clearSamples()
    this.player.cancel()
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
    this.rulesBefore ??= readRules()
    if (document.visibilityState !== "visible") {
      this.backlog.push(notice)
      this.log(`edit ${notice.seq}: tab is hidden, kept for the return`)
      return
    }
    // Absorb unrelated drift so the before state is the one the edit starts from.
    if (this.ready && !this.dirty && !this.settling) this.baseline()
    this.edits.add(notice, now)
    this.log(`edit ${notice.seq}: ${notice.kind} file changed, owner ${notice.owner ?? "pending"}`)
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
      this.player.cancel()
      return
    }
    const url = location.pathname + location.search
    if (this.backlog.length === 0 || !this.ready || url !== this.url) {
      for (const { seq } of this.backlog.splice(0)) this.seen(seq)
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
    const added = new Set(
      notices.filter((notice) => notice.owner === "claude").flatMap((notice) => notice.added),
    )
    for (const { seq } of notices) this.seen(seq)
    const found = [...this.stable.values()].filter(
      ({ text }) => text !== "" && added.has(fingerprint(this.salt, textToken(text))),
    )
    if (added.size === 0) return
    this.log(`after a reload: ${found.length} places carry text of the edits before it`)
    this.player.play({
      changes: found.slice(0, MAX_FOCAL).map((snapshot) => ({
        uid: snapshot.uid,
        before: snapshot,
        after: snapshot,
        actions: [{ kind: "appear", uid: snapshot.uid }],
      })),
      label: "claude",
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
    this.suppressUntil = performance.now() + NAVIGATION_WINDOW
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
    this.hurry()
  }

  /**
   * The page changes right after a file of Claude did. This runs before the browser paints
   * that change, so the cue can start from the old look without the new one flashing first.
   * Whatever is not final yet, such as a stylesheet still on its way, is picked up by the
   * usual settled measurement afterwards.
   */
  private hurry() {
    const edits = this.edits.open
    if (edits.length === 0) return
    if (edits.some((edit) => edit.owner !== "claude")) {
      if (edits.some((edit) => edit.owner === null))
        this.log("the page changed before the owner was known: the cue starts a moment late")
      return
    }
    if (!this.connected || !this.ready || this.settling || this.rebaseline || this.returning) return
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
    // A cue may be holding an element in its old look. What counts is the page itself.
    const resume = this.player.suspend()
    try {
      if (this.structureChanged) {
        this.structureChanged = false
        this.registry.refresh()
      }
      this.measuredAt = performance.now()
      return this.registry.capture(this.revision)
    } finally {
      resume()
    }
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
    if (!this.ready) this.readyAt = now
    if (returning) {
      const notices = this.backlog.splice(0)
      for (const { seq } of notices) this.seen(seq)
      this.remember(frame, now)
      this.ready = true
      const changes = diffFrames(before, frame)
      const hits = this.ruleHits(changes)
      if (this.edits.open.length === 0) this.rulesBefore = null
      if (silent || !notices.some((notice) => notice.owner === "claude")) {
        this.log(`return: ${notices.length} edits, none of Claude or nothing to compare`)
        return
      }
      const away = new Edits()
      for (const notice of notices) away.add(notice, now)
      const choice = choose(
        changes,
        away.open,
        this.salt,
        this.evidenceFor(changes, -Infinity),
        hits,
        this.restless.noisy(changes, now, true),
      )
      this.log(
        choice
          ? `return: ${choice.changes.length} of ${choice.total} places shown, ${choice.level}`
          : `return: ${notices.length} edits, the page looks the same`,
      )
      // The moment has passed, so this says where and does not replay.
      if (choice) this.player.play({ changes: choice.changes, label: "claude", brief: true })
      return
    }
    this.ready = true
    const since = this.textSince
    this.remember(frame, now)
    if (this.arrivals.length > 0) this.greet()
    if (silent) return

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
      if (!edits.some((edit) => edit.owner === "claude")) {
        this.log(`${changes.length} places changed after your own edit: not shown`)
        continue
      }
      const since = Math.min(...edits.map((edit) => edit.receivedAt)) - LATE_WINDOW
      const hits = this.ruleHits(changes)
      const choice = choose(
        changes,
        edits,
        this.salt,
        this.evidenceFor(changes, since),
        hits,
        noisy,
      )
      if (!choice) {
        this.log(`${changes.length} places changed, none in a way the edit explains: not shown`)
        continue
      }
      // A guess next to a click of the user could be the click.
      const label = choice.level === "visual" && now - this.userAt <= USER_DOUBT ? null : "claude"
      for (const edit of edits) edit.shown = choice.level
      // Owned edits are not ticks, however quickly they follow each other.
      for (const change of choice.changes) {
        this.restless.forget(change)
        const known = this.textSince.get(change.uid)
        if (known) known.at = -Infinity
      }
      const brief = now - revision.at > REWIND_LIMIT
      this.log(
        `shown: ${choice.changes.length} of ${choice.total} places, ${choice.level}` +
          `${label ? "" : ", unnamed"}${brief ? ", still" : ""}`,
      )
      this.player.play({ changes: choice.changes, label, brief, shifts: revision.shifts })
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
          if (!edit.shown) this.log(`edit ${edit.seq}: the page did not change`)
          this.seen(edit.seq)
        }
        if (this.edits.open.length === 0) {
          this.rulesBefore = null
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
