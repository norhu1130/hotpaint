import type { Registry } from "./snapshot"
import {
  actionOf,
  JOIN,
  SWEEP_PROPERTIES,
  UNTURNED,
  type Rect,
  type Snapshot,
  type TargetChange,
} from "./types"

type Known = {
  registry: Registry
  /** What came to the page together, by the element that was put in. */
  born: Element[]
  /** What went together: the uids in each element that was taken out. */
  gone: Set<string>[]
  /** Elements that took the place of another one, or gave theirs. */
  remade: Set<string>
  revision: number
}

/**
 * A card that is added has a title, a text and a button, and still is one thing. Its parts are
 * put together again, so that one pointer shows it and not five. `memberOf` gives for such a
 * change one of those that it stands for.
 */
export function asWholes(changes: TargetChange[], known: Known) {
  const members = new Map<TargetChange, TargetChange>()
  let parts = changes
  const join = (own: TargetChange[], whole: TargetChange) => {
    members.set(whole, own[0]!)
    const first = parts.indexOf(own[0]!)
    parts = parts.flatMap((part, i) => (i === first ? [whole] : own.includes(part) ? [] : [part]))
  }
  const { registry, remade } = known
  const kept = [...remade].flatMap((uid) => registry.node(uid) ?? [])
  const isNew = (root: Element) => !kept.some((node) => root.contains(node))
  const outermost = known.born.filter(
    (root, i, all) => !all.some((other, j) => i !== j && other !== root && other.contains(root)),
  )
  for (const root of new Set(outermost)) {
    const own = parts.filter((change) => {
      const node = actionOf(change, "appear") && registry.node(change.uid)
      return node && root.contains(node)
    })
    if (own.length < 2 || root.getClientRects().length === 0 || !isNew(root)) continue
    const now = registry.measure(root, known.revision)
    const uid = now.uid
    join(own, { uid, before: now, after: now, actions: [{ kind: "appear", uid }] })
  }
  for (const uids of known.gone) {
    const own = parts.filter((change) => actionOf(change, "leave") && uids.has(change.uid))
    if (own.length < 2 || [...uids].some((uid) => remade.has(uid))) continue
    const rect = around(own.map((change) => actionOf(change, "leave")!.rect))
    const inside = own.flatMap((change) => [change.before, ...actionOf(change, "leave")!.inside])
    const was = { ...unpainted(own[0]!.before), uid: `whole:${own[0]!.uid}`, rect }
    const { uid } = was
    join(own, { uid, before: was, after: was, actions: [{ kind: "leave", uid, rect, inside }] })
  }
  return { changes: parts, memberOf: (change: TargetChange) => members.get(change) ?? change }
}

function around(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((rect) => rect.x))
  const y = Math.min(...rects.map((rect) => rect.y))
  return {
    x,
    y,
    width: Math.max(...rects.map((rect) => rect.x + rect.width)) - x,
    height: Math.max(...rects.map((rect) => rect.y + rect.height)) - y,
  }
}

/** A box that shows nothing of its own, such as the item around the parts. */
const unpainted = (item: Snapshot): Snapshot => ({
  ...item,
  text: "",
  words: undefined,
  styles: {
    ...item.styles,
    backgroundColor: "rgba(0, 0, 0, 0)",
    borderColor: "",
    borderWidth: "0px",
    boxShadow: "none",
    opacity: "1",
    source: "",
    transform: UNTURNED,
    sweep: SWEEP_PROPERTIES.map(() => "").join(JOIN),
  },
})
