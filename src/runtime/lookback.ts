import type { MissedOffer } from "../overlay/root"
import { isAgentOwner, normalizeText, type Notice, type Owner } from "../shared/protocol"
import { MAX_FOCAL } from "./edits"
import { isMissedEdit, Missed, type MissedEdit } from "./missed"
import { ruleMatcher, type StyleRules } from "./rules"
import { ownText, type Registry } from "./snapshot"
import type { TargetChange } from "./types"
import { classFinder, sinceVisit, type Visit } from "./visits"
import type { Witnesses } from "./witnesses"

/** How long the contents of a page that was just entered may take to arrive. */
const ARRIVAL = 8000
const MAX_ELSEWHERE = 50
const MAX_SELECTORS = 50
const STORAGE_KEY = "hotpaint:missed"

/** An edit that changed nothing on the page that was open: only what it wrote is known. */
type Elsewhere = {
  owner: string
  page: string
  kind: Notice["kind"]
  added: string[]
  /** Of the style rules that it changed and that the open page has as well. */
  selectors: string[]
  /** Those that the open page did not have. After a reload, it can have them because of the edit. */
  fresh: string[]
  reloaded?: boolean
}

type LookbackHost = {
  registry: Registry
  witnesses: Witnesses
  rules: StyleRules
  /** Path of the page that is open. */
  page: () => string
  revision: () => number
  touring: () => boolean
  offer: (offer: MissedOffer) => void
  log: (line: string) => void
}

/**
 * The edits that nobody may have seen: made behind a hidden tab, out of view, while the page
 * was left alone, or to a page that was not open. They are kept for a reload and offered.
 */
export class Lookback {
  private missed = new Missed()
  private elsewhere: Elsewhere[] = []
  /** Until when a page that was just entered is searched for the edits made to it before. */
  private arrivingUntil = -Infinity
  /** What that page was like when it was left. */
  private visit: Visit | undefined
  /** When the developer last edited something. */
  private ownAt = -Infinity
  /** Somebody is back, and is offered what may have been missed. */
  private offering = false

  constructor(private host: LookbackHost) {}

  /** Take over what the page kept before it was reloaded. False when that was another run. */
  restore(): boolean {
    try {
      const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") as {
        salt?: string
        missed?: unknown[]
        elsewhere?: Elsewhere[]
      } | null
      if (saved?.salt !== this.host.witnesses.salt) return false
      this.missed.restore((saved.missed ?? []).filter(isMissedEdit))
      // Also those of this page: a template of a backend shows only after a reload.
      const kept = (saved.elsewhere ?? []).map((edit) => ({ ...edit, reloaded: true }))
      this.elsewhere = [...kept, ...this.elsewhere]
      this.enter()
      return true
    } catch {
      // Without storage a reload forgets what was missed.
      return false
    }
  }

  /** Keep the offer and what a reload needs in step with the list. */
  publish() {
    const { certain, unsure } = this.missed.count(this.host.page())
    if (unsure === 0) this.offering = false
    this.host.offer({
      count: certain + (this.offering ? unsure : 0),
      certain: certain > 0,
      touring: this.host.touring(),
    })
    const { salt } = this.host.witnesses
    if (salt === "") return
    try {
      const missed = this.missed.save()
      const { elsewhere } = this
      if (missed.length === 0 && elsewhere.length === 0) sessionStorage.removeItem(STORAGE_KEY)
      else sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ salt, missed, elsewhere }))
    } catch {
      // Blocked or full. The list then lasts until the next load.
    }
  }

  /**
   * Bring up to date what waits for a look, and keep what may not have been seen. `away` is
   * null when somebody was there.
   */
  keep(
    changes: TargetChange[],
    away: "certain" | "unsure" | null,
    labelOf: (change: TargetChange) => string,
  ) {
    const page = this.host.page()
    for (const change of changes)
      if (away === null) this.missed.update(change)
      else this.missed.add({ change, label: labelOf(change), page, certain: away === "certain" })
    this.publish()
  }

  /**
   * Somebody is at the page. If it was left alone for long, they may have watched or not, so
   * the edits of that time are offered until they are played or dismissed.
   */
  offerUnsure() {
    if (this.offering || this.missed.count(this.host.page()).unsure === 0) return
    this.offering = true
    this.publish()
  }

  /** The next missed edit of this page. It is not on the list any more. */
  take(): MissedEdit | undefined {
    return this.missed.take(this.host.page())
  }

  clear() {
    this.missed.clear()
    this.publish()
  }

  /**
   * Keep a place whose change was not measured. Its old words may still be known. One that is
   * not new gets an outline and is not said to be added.
   */
  pointOut(element: Element, label: string, isNew = true) {
    const { registry, witnesses } = this.host
    const after = registry.measure(element, this.host.revision())
    const { uid } = after
    const old = normalizeText(
      [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => witnesses.oldText(node) ?? node.nodeValue ?? "")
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
          : isNew
            ? [{ kind: "appear", uid }]
            : [],
      },
      label,
      page: this.host.page(),
      certain: true,
      still: !replay,
    })
  }

  /**
   * The developer edited something. A rule that changed does not say whose work it is, so from
   * a time with such an edit in it no rule is taken for the work of an agent.
   */
  noteOwn() {
    this.ownAt = performance.now()
  }

  /** A page was entered, whose contents may still be on their way. */
  enter(visit?: Visit) {
    this.visit = visit
    this.arrivingUntil = performance.now() + ARRIVAL
  }

  /** On a page that was just entered: find what edits brought to it before. */
  search() {
    if (performance.now() > this.arrivingUntil) return
    const { registry, log } = this.host
    const page = this.host.page()
    this.missed.relink(page, (known) => {
      const element = registry.locate(known)
      return element && registry.measure(element, this.host.revision()).uid
    })
    const waiting = this.elsewhere.filter((edit) => edit.page !== page || edit.reloaded)
    if (waiting.length === 0) return
    const texts = this.texts().filter(({ text }) => !this.visit?.texts.has(text))
    const styled = this.styledBy()
    let found = 0
    for (const edit of waiting) {
      const added = new Set(edit.page === page ? edit.fresh : edit.added)
      const written = texts.filter(({ token }) => added.has(token)).slice(0, MAX_FOCAL)
      const painted = written.length > 0 ? [] : styled(edit, added)
      if (written.length + painted.length === 0) continue
      this.elsewhere = this.elsewhere.filter((other) => other !== edit)
      found += written.length + painted.length
      for (const { element } of written) this.pointOut(element, edit.owner)
      for (const { element, change } of painted)
        if (change) this.missed.add({ change, label: edit.owner, page, certain: true })
        else this.pointOut(element, edit.owner, false)
    }
    if (found === 0) return
    log(`${found} places carry edits made while another page was open`)
    this.publish()
  }

  /**
   * Finds the elements that an edit gave another style, by its class names and by the rules it
   * changed. When the look before is known, it says what is different, and without a
   * difference there is nothing to show.
   */
  private styledBy() {
    const { registry, rules, witnesses, page, revision } = this.host
    const { visit } = this
    const elements = registry.all().filter((element) => element.getClientRects().length > 0)
    const byClass = classFinder(elements, witnesses.salt, visit)
    return (edit: Elsewhere, added: Set<string>) => {
      const selectors = edit.page === page() ? [] : [...edit.selectors]
      if (edit.kind === "style" && visit?.rules && this.ownAt < visit.at)
        selectors.push(...rules.selectorsSince(visit.rules))
      const ruled = selectors.length > 0 ? ruleMatcher(selectors, elements) : () => null
      const places = new Set([
        ...byClass(added),
        ...elements.filter((element) => ruled(element) === element),
      ])
      return [...places]
        .map((element) => {
          const change = visit && sinceVisit(registry.measure(element, revision()), visit)
          return { element, change }
        })
        .filter(({ change }) => !change || change.actions.length > 0)
        .slice(0, MAX_FOCAL)
    }
  }

  /** What the open page says, and where. */
  private texts(): { element: Element; text: string; token: string }[] {
    const { registry, witnesses } = this.host
    return registry.all().flatMap((element) => {
      const text = ownText(element)
      return text === "" || element.getClientRects().length === 0
        ? []
        : [{ element, text, token: witnesses.tokenOf(text) }]
    })
  }

  /** An edit that belongs to a page that is not open. Returns how to forget it again. */
  addElsewhere(edit: {
    owner: Owner | null
    page: string
    kind: Notice["kind"]
    added: Iterable<string>
  }): () => void {
    if (!isAgentOwner(edit.owner)) return () => {}
    const added = [...edit.added]
    const { rules } = this.host
    const selectors =
      this.ownAt < rules.openedAt ? rules.selectorsSince().slice(0, MAX_SELECTORS) : []
    if (added.length + selectors.length === 0 && edit.kind !== "style") return () => {}
    const here = new Set(this.texts().map(({ token }) => token))
    const fresh = added.filter((token) => !here.has(token))
    const { owner, page, kind } = edit
    const entry: Elsewhere = { owner, page, kind, added, fresh, selectors }
    this.elsewhere = [...this.elsewhere, entry].slice(-MAX_ELSEWHERE)
    if (edit.page !== this.host.page()) this.search()
    this.publish()
    return () => {
      this.elsewhere = this.elsewhere.filter((other) => other !== entry)
      this.publish()
    }
  }
}
