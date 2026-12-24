import { Player } from "../overlay/queue"
import { Overlay } from "../overlay/root"
import { rebase } from "../runtime/missed"
import { EXCLUDED, hasFiniteAnimation, ownText, Registry, toViewport } from "../runtime/snapshot"
import { diffFrames } from "../runtime/diff"
import type { Rect, Snapshot, TargetChange, VisualAction } from "../runtime/types"
import type { Branch } from "./align"
import { oldPage, rewind, type Hold, type OldPage } from "./rewind"
import { compare, stepsOf, type Reading, type Step } from "./compare"

/** How long nothing may happen before the page counts as loaded, and the longest wait for it. */
const QUIET = 500
const MAX_SETTLE = 8000
/** Long pages are scrolled through once, so that what loads on sight is there. */
const MAX_SCREENS = 40
const GLANCE = 60
/** More than this nobody watches. The list has them all. */
const MAX_PLAYED = 30
/** A look at each place before something changes there, and at the end. */
const LEAD = 700
const REST = 500

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const registry = new Registry(() => {}, true)
let steps: Step[] = []
let old: OldPage = { parents: new Map(), rects: new Map() }

/** The two versions run at different addresses, which must not count as a change. */
function portable(snapshot: Snapshot): Snapshot {
  const clean = (value: string) =>
    value.replaceAll(location.origin, "").replace(/([?&])dpl=[\w-]+&?/g, "$1")
  const { styles } = snapshot
  return {
    ...snapshot,
    styles: { ...styles, source: clean(styles.source), sweep: clean(styles.sweep) },
  }
}

/** Resolves when the page has loaded, drawn everything and stands still. */
async function settle() {
  const hidden = new CSSStyleSheet()
  hidden.replaceSync(
    "nextjs-portal, vite-plugin-checker-error-overlay { display: none !important }",
  )
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, hidden]
  if (document.readyState !== "complete")
    await new Promise((resolve) => window.addEventListener("load", resolve, { once: true }))
  let touched = performance.now()
  const watcher = new MutationObserver(() => (touched = performance.now()))
  watcher.observe(document, { subtree: true, childList: true, characterData: true })
  const until = performance.now() + MAX_SETTLE
  const quiet = async () => {
    while (performance.now() < until) {
      const busy =
        performance.now() - touched < QUIET ||
        document.fonts.status === "loading" ||
        hasFiniteAnimation() ||
        [...document.images].some((image) => !image.complete && image.loading !== "lazy")
      if (!busy) return
      await wait(50)
    }
  }
  await quiet()
  const { scrollHeight } = document.documentElement
  for (let screen = 1; screen <= MAX_SCREENS; screen++) {
    const top = screen * window.innerHeight
    if (top >= scrollHeight) break
    window.scrollTo({ top, behavior: "instant" })
    await wait(GLANCE)
  }
  window.scrollTo({ top: 0, behavior: "instant" })
  await wait(GLANCE)
  await quiet()
  watcher.disconnect()
}

function outlineOf(element: Element): Branch {
  return {
    uid: registry.uid(element),
    tag: element.tagName.toLowerCase(),
    id: element.id,
    classes: element.getAttribute("class") ?? "",
    text: ownText(element),
    inside: [...element.children]
      .filter((child) => !child.matches(EXCLUDED))
      .map((child) => outlineOf(child)),
  }
}

function read(): Reading {
  registry.refresh()
  const frame = registry.capture(0)
  return {
    elements: [...frame.values()].map(portable),
    page: portable(frame.page!),
    outside: [...frame.outside!],
    animating: [...frame.animating!],
    outline: outlineOf(document.body),
  }
}

/** Finds the changes and keeps them for `play`. This page is the new version. */
function prepare(before: [Reading, Reading], first: Reading) {
  const { changes, restless, renamed } = compare(before, [first, read()])
  old = oldPage(renamed.outline, renamed.elements)
  steps = stepsOf(changes, window.innerHeight)
  return {
    words: steps.map((step) => step.words),
    played: Math.min(steps.length, MAX_PLAYED),
    restless,
  }
}

const goneOf = ({ actions }: TargetChange) => {
  const leave = actions.find((action) => action.kind === "leave")
  return leave?.kind === "leave" ? leave : null
}

const boxOf = (change: TargetChange) => {
  const gone = goneOf(change)
  return gone ? toViewport(gone.rect) : registry.node(change.uid)?.getBoundingClientRect()
}

/** Scroll to where a change is. False when it is in view already. */
function goTo(change: TargetChange): boolean {
  const element = registry.node(change.uid)
  const box = boxOf(change)
  if (!box || element === document.body) return false
  const from = window.scrollY
  const top = box.y + (box.height <= window.innerHeight ? box.height / 2 : window.innerHeight / 2)
  const isSeen = box.y >= 0 && box.y + box.height <= window.innerHeight
  if (isSeen) return false
  if (element && !goneOf(change))
    // Also when it is inside of a box that scrolls by itself.
    element.scrollIntoView({
      block: box.height <= window.innerHeight ? "center" : "start",
      behavior: "instant",
    })
  else window.scrollBy({ top: top - window.innerHeight / 2, behavior: "instant" })
  return window.scrollY !== from
}

/** A removed element at the room that is kept for it, with everything that was inside. */
function standing(change: TargetChange, hold: Hold): TargetChange {
  const gone = goneOf(change)
  const place = gone && hold.gone?.()
  if (!gone || !place) return change
  const [dx, dy] = [place.x - gone.rect.x, place.y - gone.rect.y]
  const moved = (snapshot: Snapshot): Snapshot => ({ ...snapshot, rect: shift(snapshot.rect) })
  const shift = (rect: Rect): Rect => ({ ...rect, x: rect.x + dx, y: rect.y + dy })
  return {
    ...change,
    before: moved(change.before),
    after: moved(change.after),
    actions: [{ ...gone, rect: shift(gone.rect), inside: gone.inside.map(moved) }],
  }
}

/** Not what was only done to hold the element in its old place. */
const isPartOf = (change: TargetChange, action: VisualAction) =>
  change.actions.some(
    (planned) =>
      planned.kind === action.kind &&
      (planned.kind !== "style" || action.kind !== "style" || planned.property === action.property),
  )

const measure = () => {
  registry.refresh()
  return registry.capture(0)
}

/**
 * Turns the page into the old version and plays one step after another, so that at any moment
 * it looks as if only the steps so far had been made.
 */
async function play() {
  const player = new Player(new Overlay())
  player.resolve = (uid) => registry.node(uid)
  const holds = new Map<TargetChange, Hold>()
  // What contains others comes first, because its size depends on theirs.
  for (const { changes } of steps.slice(0, MAX_PLAYED).toReversed())
    for (const change of changes) holds.set(change, rewind(change, registry, old))
  const total = Math.min(steps.length, MAX_PLAYED)
  const start = Date.now()
  await wait(LEAD)
  for (const [index, step] of steps.slice(0, total).entries()) {
    const planned = step.changes.map((change) => {
      // One that is not on the page yet has a place only once it is released.
      const isNew = change.actions.some((action) => action.kind === "appear")
      if (isNew) holds.get(change)!.release()
      return { change: standing(change, holds.get(change)!), isNew }
    })
    const moved = goTo(planned[0]!.change)
    for (const { change, isNew } of planned)
      if (isNew) holds.set(change, rewind(change, registry, old))
    if (moved) await wait(LEAD)

    const before = measure()
    for (const change of step.changes) holds.get(change)!.release()
    const after = measure()
    const found = diffFrames(before, after)
    const changes = planned.flatMap(({ change }) => {
      if (goneOf(change)) return change
      const element = registry.node(change.uid)
      if (!element) return []
      const now = found.find(({ uid }) => uid === change.uid)
      const actions = now?.actions.filter((action) => isPartOf(change, action)) ?? []
      if (now && actions.length > 0) return { ...now, actions }
      return rebase(change, registry.measure(element, 0)).change
    })
    player.play({ changes, label: `${index + 1}/${total}`, brief: false, shifts: found.shifts })
    await player.idle()
  }
  await wait(REST)
  return start
}

Object.assign(globalThis, { hotpaintReview: { settle, read, prepare, play } })
