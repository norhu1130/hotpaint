import { normalizeText } from "../shared/protocol"
import { isClear } from "./css"
import {
  JOIN,
  MORPH_NAMES,
  PAGE_UID,
  RESTYLE_NAMES,
  SPACING_NAMES,
  STANDBACK_PROPERTIES,
  SWEEP_PROPERTIES,
  SWEEP_TEXT_PROPERTIES,
  type Frame,
  type Rect,
  type Snapshot,
  type StyleName,
} from "./types"

const MAX_TARGETS = 200
const MAX_CANDIDATES = 2000

export const SEMANTIC =
  "h1,h2,h3,h4,h5,h6,p,a,button,[role=button],section,article,main,nav,header,footer,aside,form,ul,ol"
/** Shown as a box. Their content is never copied. */
export const MEDIA = "img,video,audio,canvas,iframe,embed,object,svg"
/** Tracked only when they own text directly. */
export const TEXTUAL =
  "span,div,li,label,blockquote,figcaption,td,th,dt,dd,strong,em,small,code,b,i,u,s,mark,q,cite,abbr,dfn,kbd,samp,var,sub,sup,time,data,ins,del,pre,summary,legend,caption,address,bdi,bdo,rt,font"
/** Tracked without text when they paint a background, border or shadow of their own. */
export const BOX =
  "div,dl,menu,figure,fieldset,details,dialog,hgroup,search,table,thead,tbody,tfoot,tr,center,dir,hr,li,td,th,span,i,b,em,strong,small,mark,label,sub,sup,code,kbd,u,s,abbr,time,data,figcaption,blockquote,pre,address,summary,legend,caption,dt,dd"
const CANDIDATE = `${SEMANTIC},${MEDIA},${TEXTUAL},${BOX}`

/** An element that the page names itself, such as `my-badge`. No selector covers them all. */
export const isCustom = (element: Element) => element.localName.includes("-")

/** What to look for on a page, together with the names of its custom elements. */
function candidatesOf(root: Element): string {
  const names = new Set<string>()
  for (const element of root.getElementsByTagName("*"))
    if (isCustom(element)) names.add(CSS.escape(element.localName))
  return [CANDIDATE, ...names].join()
}

/** Editable fields, live regions and framework or Hotpaint UI are never read. */
export const EXCLUDED = [
  "input",
  "textarea",
  "select",
  "option",
  "output",
  "optgroup",
  "datalist",
  "meter",
  "progress",
  "[contenteditable]:not([contenteditable=false])",
  "[aria-live]:not([aria-live=off])",
  "[role=status]",
  "[role=alert]",
  "[role=log]",
  "[role=timer]",
  "[role=marquee]",
  "[role=progressbar]",
  "[role=textbox]",
  "script",
  "style",
  "head",
  "noscript",
  "svg *",
  "nextjs-portal",
  "next-route-announcer",
  "vite-error-overlay",
  "hotpaint-overlay",
].join(",")

export const isExcluded = (element: Element) => element.closest(EXCLUDED) !== null

/**
 * The text of an element as a whole and in its pieces. Next to a `<b>` or a link, the source has
 * only the piece.
 */
export function textsOf(element: Element): string[] {
  const pieces = [...element.childNodes].flatMap((node) =>
    node.nodeType === Node.TEXT_NODE ? [normalizeText(node.nodeValue ?? "")] : [],
  )
  return [...new Set([ownText(element), ...pieces])].filter((text) => text !== "")
}

export function ownText(element: Element): string {
  let text = ""
  for (const node of element.childNodes)
    if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue
  return normalizeText(text)
}

/** Where the words of an element stand, when they are one line between other elements. */
function wordsOf(element: Element): DOMRect | undefined {
  if (element.childElementCount === 0) return undefined
  const words = [...element.childNodes].filter(
    (node) => node instanceof Text && node.data.trim() !== "",
  )
  if (words.length !== 1) return undefined
  const range = document.createRange()
  range.selectNodeContents(words[0]!)
  const lines = [...range.getClientRects()].filter(({ width }) => width > 0)
  return lines.length === 1 ? lines[0] : undefined
}

/** A background, border or shadow of its own. */
export function hasPaint(element: Element): boolean {
  const style = getComputedStyle(element)
  return (
    style.backgroundImage !== "none" ||
    style.boxShadow !== "none" ||
    !isClear(style.backgroundColor) ||
    (style.borderStyle !== "none" && /[1-9]/.test(style.borderWidth))
  )
}

const isCandidate = (element: Element) =>
  element.matches(`${SEMANTIC},${MEDIA}`) ||
  ((isCustom(element) || element.matches(TEXTUAL)) && ownText(element) !== "") ||
  ((isCustom(element) || element.matches(BOX)) && hasPaint(element))

/** The markup of a drawing without the names it gives its parts. A framework makes them up. */
function drawingOf(element: Element): string {
  const ids = [...element.querySelectorAll("[id]")].map(({ id }) => id)
  return ids.reduce(
    (markup, id, i) => markup.replaceAll(`"${id}"`, `"${i}"`).replaceAll(`#${id}`, `#${i}`),
    element.innerHTML,
  )
}

/** What a media element shows. A hash stands in for drawn content, which is never kept. */
function sourceOf(element: Element): string {
  if (element instanceof HTMLImageElement) return element.currentSrc || element.src
  if (element instanceof HTMLVideoElement) return `${element.currentSrc}${JOIN}${element.poster}`
  if (element instanceof SVGElement) {
    const markup = drawingOf(element)
    let hash = markup.length
    for (let i = 0; i < Math.min(markup.length, 4000); i++)
      hash = (hash * 31 + markup.charCodeAt(i)) | 0
    return String(hash)
  }
  return element.getAttribute("src") ?? element.getAttribute("data") ?? ""
}

function readStyles(element: Element, computed: CSSStyleDeclaration): Record<StyleName, string> {
  const styles = {} as Record<StyleName, string>
  for (const name of MORPH_NAMES) styles[name] = computed[name]
  // Unpainted borders and outlines still carry a color, which follows the text color.
  if (computed.borderStyle === "none" || !/[1-9]/.test(computed.borderWidth))
    styles.borderColor = ""
  if (computed.outlineStyle === "none") styles.outline = "none"
  for (const name of RESTYLE_NAMES) styles[name] = computed[name]
  for (const name of SPACING_NAMES) styles[name] = computed[name]
  const join = (names: readonly string[]) =>
    names.map((name) => computed.getPropertyValue(name)).join(JOIN)
  styles.transform = join(["translate", "rotate", "scale", "transform"])
  styles.sweep = join(SWEEP_PROPERTIES)
  // The fill follows the text color unless it is set, and then it is a change of its own.
  const fill = computed.getPropertyValue("-webkit-text-fill-color")
  styles.sweepText = join(SWEEP_TEXT_PROPERTIES) + JOIN + (fill === computed.color ? "" : fill)
  styles.standback = join(STANDBACK_PROPERTIES)
  styles.source = element.matches(MEDIA) ? sourceOf(element) : ""
  return styles
}

/**
 * Owns node identity and the viewport set. Live nodes stay in here; snapshots
 * carry only copied numbers and strings.
 */
export class Registry {
  private uids = new WeakMap<Element, string>()
  private nodes = new Map<string, WeakRef<Element>>()
  private nextUid = 1
  private candidates = new Set<Element>()
  /** Boxes that would be followed if they painted anything. */
  private plain = new Set<string>()
  private onScreen = new Map<Element, boolean>()
  private intersection: IntersectionObserver
  private resize: ResizeObserver

  /**
   * `everywhere` also measures what is out of view, and more of it. That takes longer than a
   * page that somebody uses can wait.
   */
  constructor(
    onResize: () => void,
    private everywhere = false,
  ) {
    this.intersection = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        this.onScreen.set(entry.target, entry.isIntersecting)
        if (entry.isIntersecting) this.resize.observe(entry.target)
        else this.resize.unobserve(entry.target)
      }
    })
    this.resize = new ResizeObserver(onResize)
  }

  /** Reconcile the candidate list with the document. Called only when structure may have changed. */
  refresh() {
    const found = new Set<Element>()
    const plain = new Set<string>()
    for (const element of document.body.querySelectorAll(candidatesOf(document.body))) {
      if (found.size >= MAX_CANDIDATES) break
      if (isExcluded(element)) continue
      if (isCandidate(element)) found.add(element)
      else plain.add(this.name(element))
    }
    this.plain = plain
    for (const element of this.candidates) {
      if (found.has(element)) continue
      this.intersection.unobserve(element)
      this.resize.unobserve(element)
      this.onScreen.delete(element)
      const uid = this.uids.get(element)
      if (uid && !element.isConnected) this.nodes.delete(uid)
    }
    for (const element of found)
      if (!this.candidates.has(element)) this.intersection.observe(element)
    this.candidates = found
  }

  /** The element became something to follow, or stopped being it, since the last refresh. */
  isStale(element: Element): boolean {
    if (!element.isConnected || !(isCustom(element) || element.matches(CANDIDATE))) return false
    return this.candidates.has(element) !== (isCandidate(element) && !isExcluded(element))
  }

  /** uid of an element that has been read before. */
  find(element: Element): string | undefined {
    return this.uids.get(element)
  }

  node(uid: string): Element | undefined {
    if (uid === PAGE_UID) return document.body
    const element = this.nodes.get(uid)?.deref()
    return element?.isConnected ? element : undefined
  }

  /**
   * The element that was measured as `known`, wherever it is now. After a remount it is the
   * one with the same words in the same parent.
   */
  locate(known: Snapshot): Element | undefined {
    const node = this.node(known.uid)
    if (node) return node
    for (const element of this.candidates)
      if (
        element.isConnected &&
        element.tagName.toLowerCase() === known.tag &&
        ownText(element) === known.text &&
        (known.text !== "" || slotOf(element) === known.slot) &&
        pathOf(element.parentElement) === known.parentKey
      )
        return element
    return undefined
  }

  /** The element that has now the place in which this one stood. */
  parentOf({ parentKey }: Snapshot): Element | undefined {
    let place: Element = document.body
    for (const part of parentKey === "" ? [] : parentKey.split(">")) {
      const [tag, slot] = part.split(":")
      const next = part.startsWith("#")
        ? document.getElementById(part.slice(1))
        : place.children[Number(slot)]
      if (!next || (slot !== undefined && next.tagName.toLowerCase() !== tag)) return undefined
      place = next
    }
    return place
  }

  all(): Element[] {
    return [...this.candidates].filter((element) => element.isConnected)
  }

  /** Followed elements that are rendered outside of what can be seen now. */
  outOfView(): Element[] {
    return [...this.candidates].filter((element) => {
      const box = element.getBoundingClientRect()
      return (
        element.isConnected &&
        box.width > 0 &&
        box.height > 0 &&
        (box.bottom <= 0 ||
          box.right <= 0 ||
          box.top >= window.innerHeight ||
          box.left >= window.innerWidth)
      )
    })
  }

  /** One element as it is now. */
  measure(element: Element, revision: number): Snapshot {
    const scroll = { x: window.scrollX, y: window.scrollY }
    return element === document.body
      ? this.readPage(revision, scroll)
      : this.read(element, revision, scroll)
  }

  /** Reads only. No writes happen while capturing. */
  capture(revision: number): Frame {
    const frame: Frame = new Map()
    const outside = new Set<string>()
    const animating = new Set<string>()
    const scroll = { x: window.scrollX, y: window.scrollY }
    const animated = animatedElements()
    for (const element of this.candidates) {
      if (!element.isConnected) continue
      if (frame.size >= MAX_TARGETS && !this.everywhere) {
        outside.add(this.uid(element))
        continue
      }
      if (isWithin(element, animated)) {
        animating.add(this.uid(element))
        continue
      }
      // Unknown means the observer has not reported yet. Measure those directly.
      if (this.onScreen.get(element) === false && !this.everywhere) {
        // Not intersecting is either off screen or not rendered at all.
        if (element.getClientRects().length > 0) outside.add(this.uid(element))
        continue
      }
      const snapshot = this.read(element, revision, scroll)
      if (snapshot.visible) frame.set(snapshot.uid, snapshot)
      else if (isShown(element, snapshot))
        if (this.everywhere) frame.set(snapshot.uid, { ...snapshot, visible: true })
        else outside.add(snapshot.uid)
    }
    frame.outside = outside
    frame.plain = this.plain
    frame.animating = animating
    frame.page = this.readPage(revision, scroll)
    return frame
  }

  /** `body` stands for the page. Only its styles are compared. */
  private readPage(revision: number, scroll: { x: number; y: number }): Snapshot {
    const body = document.body
    return {
      uid: PAGE_UID,
      tag: "body",
      parentKey: "",
      neighbors: "|",
      slot: 0,
      text: "",
      rect: { ...scroll, width: window.innerWidth, height: window.innerHeight },
      scroll,
      pinned: true,
      styles: readStyles(body, getComputedStyle(body)),
      interaction: "",
      visible: true,
      revision,
    }
  }

  /** Tells elements apart, also those that are not followed and cannot be found by it. */
  private name(element: Element): string {
    let uid = this.uids.get(element)
    if (!uid) {
      uid = `n${this.nextUid++}`
      this.uids.set(element, uid)
    }
    return uid
  }

  uid(element: Element): string {
    const uid = this.name(element)
    if (!this.nodes.has(uid)) this.nodes.set(uid, new WeakRef(element))
    return uid
  }

  private read(element: Element, revision: number, scroll: { x: number; y: number }): Snapshot {
    const box = element.getBoundingClientRect()
    const computed = getComputedStyle(element)
    const styles = readStyles(element, computed)
    const onScreen =
      box.width > 0 &&
      box.height > 0 &&
      box.bottom > 0 &&
      box.right > 0 &&
      box.top < window.innerHeight &&
      box.left < window.innerWidth
    let ancestor = element.parentElement
    while (ancestor && !this.candidates.has(ancestor)) ancestor = ancestor.parentElement
    const inPage = ({ x, y, width, height }: DOMRect) => ({
      x: x + scroll.x,
      y: y + scroll.y,
      width,
      height,
    })
    const words = wordsOf(element)
    return {
      uid: this.uid(element),
      tag: element.tagName.toLowerCase(),
      domId: element.id || undefined,
      parentKey: pathOf(element.parentElement),
      ancestor: ancestor ? this.uid(ancestor) : undefined,
      neighbors: `${signature(element.previousElementSibling)}|${signature(element.nextElementSibling)}`,
      slot: slotOf(element),
      text: ownText(element),
      rect: inPage(box),
      words: words && inPage(words),
      scroll,
      pinned: isPinned(element),
      styles,
      interaction: interactionOf(element),
      visible: onScreen && computed.visibility === "visible" && computed.opacity !== "0",
      revision,
    }
  }

  dispose() {
    this.intersection.disconnect()
    this.resize.disconnect()
    this.candidates.clear()
    this.onScreen.clear()
    this.nodes.clear()
  }
}

/** Rendered and not hidden, so it is merely outside the viewport. */
function isShown(element: Element, snapshot: Snapshot): boolean {
  const computed = getComputedStyle(element)
  return (
    snapshot.rect.width > 0 &&
    snapshot.rect.height > 0 &&
    computed.visibility === "visible" &&
    computed.opacity !== "0"
  )
}

/**
 * Whether at least half of an element is left where closed boxes around it cut it off. What a
 * box scrolls out of view is not cut off, so from there on the box counts in its place.
 */
export function isUncut(element: Element): boolean {
  let own: DOMRect = element.getBoundingClientRect()
  let { left, top, right, bottom } = own
  const isOpen = () => {
    const seen = Math.max(0, right - left) * Math.max(0, bottom - top)
    return seen * 2 >= own.width * own.height
  }
  let { position } = getComputedStyle(element)
  for (let box = element.parentElement; box && box !== document.body; box = box.parentElement) {
    if (position === "fixed") break
    const style = getComputedStyle(box)
    if (position === "absolute" && style.position === "static") continue
    position = style.position
    const edge = box.getBoundingClientRect()
    if (/auto|scroll/.test(style.overflow)) {
      if (!isOpen() || edge.width * edge.height === 0) return false
      own = edge
      ;({ left, top, right, bottom } = edge)
      continue
    }
    if (!/hidden|clip/.test(style.overflow)) continue
    left = Math.max(left, edge.left)
    top = Math.max(top, edge.top)
    right = Math.min(right, edge.right)
    bottom = Math.min(bottom, edge.bottom)
  }
  return isOpen()
}

/** Name of the animations with which a cue moves a real element. They are not the page's. */
export const OWN_ANIMATION = "hotpaint"

/** Elements with a running page animation or transition. Their geometry is not a settled value. */
function animatedElements(): Set<Element> {
  const elements = new Set<Element>()
  for (const animation of document.getAnimations?.() ?? []) {
    const effect = animation.effect
    if (animation.playState !== "running" || !(effect instanceof KeyframeEffect)) continue
    if (animation.id === OWN_ANIMATION) continue
    if (effect.target && effect.target.getRootNode() === document) elements.add(effect.target)
  }
  return elements
}

/** A transition that takes longer is an animation to look at, and not the way to a new style. */
const MAX_TRANSITION = 1000

function isPassing(animation: Animation): boolean {
  if (!(animation instanceof CSSTransition) || animation.playState !== "running") return false
  const end = animation.effect?.getComputedTiming().endTime
  return typeof end === "number" && end <= MAX_TRANSITION
}

/**
 * Ends the transitions of an element that is held in its old look. They would win over that,
 * and a cue shows the way to the new look instead.
 */
export function endTransitions(element: Element) {
  for (const animation of element.getAnimations()) if (isPassing(animation)) animation.finish()
}

/**
 * Puts the running transitions of the page at their end until the returned function is called.
 * An edit starts them on every element with a `transition`, and what counts is where they lead.
 * Nobody sees or hears of it, because they go on from where they were within the same task.
 */
export function skipTransitions(): () => void {
  const skipped: [Animation, CSSNumberish][] = []
  for (const animation of document.getAnimations?.() ?? []) {
    const { currentTime } = animation
    if (currentTime === null || !isPassing(animation)) continue
    animation.currentTime = animation.effect!.getComputedTiming().endTime!
    skipped.push([animation, currentTime])
  }
  return () => {
    for (const [animation, time] of skipped)
      if (animation.playState !== "idle") animation.currentTime = time
  }
}

/** True while a finite page transition runs, so the caller should wait for it to finish. */
export function hasFiniteAnimation(): boolean {
  return (document.getAnimations?.() ?? []).some((animation) => {
    const effect = animation.effect
    return (
      animation.playState === "running" &&
      animation.id !== OWN_ANIMATION &&
      effect instanceof KeyframeEffect &&
      effect.target?.getRootNode() === document &&
      !isExcluded(effect.target) &&
      Number.isFinite(effect.getComputedTiming().endTime)
    )
  })
}

function isWithin(element: Element, roots: Set<Element>): boolean {
  if (roots.size === 0) return false
  for (let node: Element | null = element; node; node = node.parentElement)
    if (roots.has(node)) return true
  return false
}

function slotOf(element: Element): number {
  let slot = 0
  for (let node = element.previousElementSibling; node; node = node.previousElementSibling) slot++
  return slot
}

function pathOf(element: Element | null): string {
  const parts: string[] = []
  for (let node = element; node && node !== document.body; node = node.parentElement) {
    if (node.id) {
      parts.push(`#${node.id}`)
      break
    }
    parts.push(`${node.tagName.toLowerCase()}:${slotOf(node)}`)
  }
  return parts.reverse().join(">")
}

function signature(element: Element | null): string {
  if (!element) return ""
  if (isExcluded(element)) return element.tagName.toLowerCase()
  return `${element.tagName.toLowerCase()}#${element.id}:${ownText(element).slice(0, 40)}`
}

function isPinned(element: Element): boolean {
  for (
    let node: Element | null = element;
    node && node !== document.body;
    node = node.parentElement
  ) {
    const { position } = getComputedStyle(node)
    if (position === "fixed" || position === "sticky") return true
  }
  return false
}

function interactionOf(element: Element): string {
  let state = ""
  let node: Element | null = element
  for (let depth = 0; depth < 4 && node && node !== document.body; depth++) {
    state += `${+node.matches(":hover")}${+node.matches(":focus-within")}${+node.matches(":active")}`
    node = node.parentElement
  }
  return state
}

export const toViewport = (rect: Rect): Rect => ({
  ...rect,
  x: rect.x - window.scrollX,
  y: rect.y - window.scrollY,
})
