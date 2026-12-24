import type { MissedOffer } from "../overlay/root"
import { isAgentOwner, normalizeText, type Owner } from "../shared/protocol"
import { MAX_FOCAL } from "./edits"
import { isMissedEdit, Missed, type MissedEdit } from "./missed"
import { ownText, type Registry } from "./snapshot"
import type { TargetChange } from "./types"
import type { Witnesses } from "./witnesses"

/** How long the contents of a page that was just entered may take to arrive. */
const ARRIVAL = 8000
const MAX_ELSEWHERE = 50
const STORAGE_KEY = "hotpaint:missed"

/** An edit that changed nothing on the page that was open: only its new words are known. */
type Elsewhere = { owner: string; page: string; added: string[] }

type LookbackHost = {
  registry: Registry
  witnesses: Witnesses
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
      this.elsewhere = [...(saved.elsewhere ?? []), ...this.elsewhere]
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

  /** Keep a place whose change was not measured. Its old words may still be known. */
  pointOut(element: Element, label: string) {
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
          : [{ kind: "appear", uid }],
      },
      label,
      page: this.host.page(),
      certain: true,
      still: !replay,
    })
  }

  /** A page was entered, whose contents may still be on their way. */
  enter() {
    this.arrivingUntil = performance.now() + ARRIVAL
  }

  /** On a page that was just entered: find the words that edits brought to it before. */
  search() {
    if (performance.now() > this.arrivingUntil) return
    const { registry, witnesses, log } = this.host
    const page = this.host.page()
    this.missed.relink(page, (known) => {
      const element = registry.locate(known)
      return element && registry.measure(element, this.host.revision()).uid
    })
    const waiting = this.elsewhere.filter((edit) => edit.page !== page)
    if (waiting.length === 0) return
    const texts = registry.all().flatMap((element) => {
      const text = ownText(element)
      return text === "" || element.getClientRects().length === 0
        ? []
        : [{ element, token: witnesses.tokenOf(text) }]
    })
    const found: { element: Element; owner: string }[] = []
    for (const edit of waiting) {
      const added = new Set(edit.added)
      const places = texts.filter(({ token }) => added.has(token)).slice(0, MAX_FOCAL)
      if (places.length === 0) continue
      this.elsewhere = this.elsewhere.filter((other) => other !== edit)
      for (const { element } of places) found.push({ element, owner: edit.owner })
    }
    if (found.length === 0) return
    for (const { element, owner } of found) this.pointOut(element, owner)
    log(`${found.length} places carry text of edits made while another page was open`)
    this.publish()
  }

  /** An edit that belongs to a page that is not open. */
  addElsewhere(edit: { owner: Owner | null; page: string; added: Iterable<string> }) {
    if (!isAgentOwner(edit.owner)) return
    const added = [...edit.added]
    if (added.length === 0) return
    const entry = { owner: edit.owner, page: edit.page, added }
    this.elsewhere = [...this.elsewhere, entry].slice(-MAX_ELSEWHERE)
    if (edit.page !== this.host.page()) this.search()
    this.publish()
  }
}
