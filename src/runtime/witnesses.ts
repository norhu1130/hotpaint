import { fingerprint, textToken, wordToken } from "../shared/protocol"
import { ownText, type Registry } from "./snapshot"
import type { Frame, TargetChange } from "./types"

const MAX_EVIDENCE = 500
const MAX_DEPARTURES = 50
/** Of how many elements in a new one the words are read. */
const MAX_INSIDE = 200
/** How long the earlier value of a rewritten text node is kept. */
const OLD_TEXT = 5000

/** An element that was rewritten, and fingerprints of the words that came and went. */
type Witness = { element: Element; at: number; tokens: Set<string> }

/** Portals and tools that put elements of their own next to the app. */
export const isForeign = (node: Node) =>
  node instanceof Element &&
  node.matches("hotpaint-overlay,nextjs-portal,next-route-announcer,vite-error-overlay,script")

const wordsOf = (value: string | null) => new Set((value ?? "").split(/\s+/).filter(Boolean))

/** Remembers what the page rewrote, to tell the cause of a change from its consequences. */
export class Witnesses {
  /** Key for the fingerprints, from the bridge. Nothing is remembered without it. */
  salt = ""
  private rewrites: Witness[] = []
  /** Elements that came to the page, for those that came where nobody could see them. */
  private births: { element: Element; at: number }[] = []
  /** The uids in each element that was taken out of the page. */
  private departures: { uids: Set<string>; at: number }[] = []
  /** What a text node said before the page rewrote it. Never leaves the page. */
  private oldTexts = new WeakMap<Node, { text: string; at: number }>()

  constructor(private registry: Registry) {}

  tokenOf(text: string): string {
    return fingerprint(this.salt, textToken(text))
  }

  /** The earlier value of a text node, if the page rewrote it a moment ago. */
  oldText(node: Node): string | undefined {
    const known = this.oldTexts.get(node)
    return known && performance.now() - known.at < OLD_TEXT ? known.text : undefined
  }

  note(record: MutationRecord, element: Element) {
    if (this.salt === "") return
    const tokens = this.tokensOf(record, element)
    if (!tokens) return
    this.rewrites.push({ element, at: performance.now(), tokens })
    if (this.rewrites.length > MAX_EVIDENCE) this.rewrites.shift()
  }

  /** What was rewritten since then and is still on the page. */
  rewrittenSince(since: number): Witness[] {
    return this.rewrites.filter(({ at, element }) => at >= since && element.isConnected)
  }

  /** What came to the page since then and is still there. */
  bornSince(since: number): Element[] {
    return this.births
      .filter(({ at, element }) => at >= since && element.isConnected)
      .map(({ element }) => element)
  }

  /** What left the page since then, by the element that was taken out. */
  goneSince(since: number): Set<string>[] {
    return this.departures.filter(({ at }) => at >= since).map(({ uids }) => uids)
  }

  /**
   * What is known about each change. A rewritten element that is not followed itself speaks
   * for the followed elements inside it if it is a plain wrapper, and otherwise for the
   * closest followed element around it, as a shape does for its drawing.
   */
  evidenceFor(changes: TargetChange[], since: number, frame: Frame): Map<string, Set<string>> {
    const evidence = new Map<string, Set<string>>()
    const add = (uid: string, tokens: Set<string>) => {
      const known = evidence.get(uid) ?? new Set<string>()
      for (const token of tokens) known.add(token)
      evidence.set(uid, known)
    }
    const nodes = changes.map((change) => [change.uid, this.registry.node(change.uid)] as const)
    for (const [index, [uid, node]] of nodes.entries())
      if (node && changes[index]!.actions.some(({ kind }) => kind === "appear"))
        add(uid, this.contentsOf(node))
    for (const { element, at, tokens } of this.rewrites) {
      if (at < since) continue
      const own = this.followed(element, frame)
      if (own) {
        add(own, tokens)
        continue
      }
      const inside = nodes.filter(([, node]) => node && element.contains(node))
      for (const [inner] of inside) add(inner, tokens)
      if (inside.length > 0) continue
      const around = this.followedAround(element, frame)
      if (around) add(around, tokens)
    }
    return evidence
  }

  /** The words in a new element, or its class names when it has no words. */
  private contentsOf(element: Element): Set<string> {
    if (this.salt === "") return new Set()
    const all = [element, ...element.querySelectorAll("*")].slice(0, MAX_INSIDE)
    const texts = all.map((inner) => ownText(inner)).filter((text) => text !== "")
    if (texts.length > 0) return new Set(texts.map((text) => this.tokenOf(text)))
    const names = all.flatMap((inner) => [...wordsOf(inner.getAttribute("class"))])
    return new Set(names.map((name) => fingerprint(this.salt, wordToken(name))))
  }

  private followed(element: Element, frame: Frame): string | undefined {
    const uid = this.registry.find(element)
    return uid && frame.has(uid) ? uid : undefined
  }

  private followedAround(element: Element, frame: Frame): string | undefined {
    let outer = element.parentElement
    for (; outer && outer !== document.body; outer = outer.parentElement) {
      const uid = this.followed(outer, frame)
      if (uid) return uid
    }
    return undefined
  }

  /** Null for a mutation that says nothing about the element itself. */
  private tokensOf(record: MutationRecord, element: Element): Set<string> | null {
    if (record.type === "characterData") {
      this.keepOldText(record)
      const texts = [record.oldValue ?? "", (record.target as CharacterData).data]
      return new Set(texts.map((text) => this.tokenOf(text)))
    }
    if (record.type === "attributes") {
      if (record.attributeName !== "class") return new Set()
      const [old, now] = [wordsOf(record.oldValue), wordsOf(element.getAttribute("class"))]
      const changed = [
        ...[...old].filter((word) => !now.has(word)),
        ...[...now].filter((word) => !old.has(word)),
      ]
      return new Set(changed.map((word) => fingerprint(this.salt, wordToken(word))))
    }
    this.keepBirths(record)
    this.keepDepartures(record)
    const texts = [...record.addedNodes, ...record.removedNodes].filter(
      (node): node is Text => node.nodeType === Node.TEXT_NODE,
    )
    // New or lost child elements are changes of their own, not of their parent.
    if (texts.length === 0) return null
    return new Set(texts.map((node) => this.tokenOf(node.data)))
  }

  /** Several rewrites in a row began with the oldest value. */
  private keepOldText({ target, oldValue }: MutationRecord) {
    if (oldValue === null || this.oldText(target) !== undefined) return
    this.oldTexts.set(target, { text: oldValue, at: performance.now() })
  }

  private keepDepartures({ removedNodes }: MutationRecord) {
    for (const node of removedNodes) {
      if (!(node instanceof Element) || isForeign(node)) continue
      const all = [node, ...node.querySelectorAll("*")]
      const uids = new Set(all.flatMap((element) => this.registry.find(element) ?? []))
      if (uids.size > 1) this.departures.push({ uids, at: performance.now() })
    }
    const extra = this.departures.length - MAX_DEPARTURES
    if (extra > 0) this.departures.splice(0, extra)
  }

  private keepBirths({ addedNodes }: MutationRecord) {
    for (const node of addedNodes)
      if (node instanceof Element && !isForeign(node))
        this.births.push({ element: node, at: performance.now() })
    if (this.births.length > MAX_EVIDENCE) this.births.splice(0, this.births.length - MAX_EVIDENCE)
  }
}
