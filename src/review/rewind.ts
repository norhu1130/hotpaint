import type { Registry } from "../runtime/snapshot"
import {
  actionOf,
  JOIN,
  OPAQUE_NAMES,
  SWEEP_PROPERTIES,
  type Rect,
  type Snapshot,
  type TargetChange,
} from "../runtime/types"
import type { Branch } from "./align"

/** Takes one change back until it is released, and says where a removed element would stand. */
export type Hold = { release(): void; gone?: () => { x: number; y: number } | null }

const TRANSFORMS = ["translate", "rotate", "scale", "transform"]
const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)

/** The styles of an element as they were, in the way of whatever the page says. */
class Styles {
  private before: {
    style: CSSStyleDeclaration
    name: string
    value: string
    priority: string
    /** Single sides that a value for all of them took the place of. */
    parts: [name: string, value: string, priority: string][]
  }[] = []

  set(element: HTMLElement | SVGElement, values: Record<string, string>) {
    const { style } = element
    // The page may animate its own changes, and this is not one of them.
    for (const [name, value] of Object.entries({ transition: "none", ...values })) {
      const known = { style, name, value: style.getPropertyValue(name) }
      const priority = style.getPropertyPriority(name)
      const all = [...style].map((part): [string, string, string] => [
        part,
        style.getPropertyValue(part),
        style.getPropertyPriority(part),
      ])
      style.setProperty(name, value, "important")
      const parts = all.filter(([part, old]) => style.getPropertyValue(part) !== old)
      this.before.push({ ...known, priority, parts })
    }
  }

  release() {
    const back = (transitions: boolean) => {
      for (const { style, name, value, priority, parts } of this.before.toReversed()) {
        if ((name === "transition") !== transitions) continue
        if (value !== "") {
          style.setProperty(name, value, priority)
          continue
        }
        style.removeProperty(name)
        for (const part of parts) style.setProperty(...part)
      }
    }
    back(false)
    // The new values have to be in effect before the page may animate again.
    document.body.getBoundingClientRect()
    back(true)
  }
}

/** Old words in the text nodes that have the new ones. Null when they are not next to each other. */
function rewrite(element: Element, text: string): (() => void) | null {
  const nodes = [...element.childNodes].filter((node) => node.nodeType !== Node.COMMENT_NODE)
  const words = nodes.filter(
    (node): node is Text => node.nodeType === Node.TEXT_NODE && node.nodeValue!.trim() !== "",
  )
  const [first] = words
  if (!first) return null
  const between = nodes.slice(nodes.indexOf(first), nodes.indexOf(words.at(-1)!) + 1)
  if (between.some((node) => node.nodeType !== Node.TEXT_NODE)) return null
  const kept = between.map((node) => [node, node.nodeValue] as const)
  const [start = ""] = /^\s*/.exec(first.data)!
  const [end = ""] = /\s*$/.exec(words.at(-1)!.data)!
  for (const [node] of kept) node.nodeValue = node === first ? start + text + end : ""
  return () => {
    for (const [node, value] of kept) node.nodeValue = value
  }
}

const isStyled = (element: Element | undefined): element is HTMLElement | SVGElement =>
  element instanceof HTMLElement || element instanceof SVGElement

/** Where an element of the old page stood, by uid. */
export type OldPage = {
  parents: Map<string, { parent: Branch; index: number }>
  rects: Map<string, Rect>
}

export function oldPage(outline: Branch, elements: Snapshot[]): OldPage {
  const parents: OldPage["parents"] = new Map()
  const visit = (parent: Branch) =>
    parent.inside.forEach((child, index) => {
      parents.set(child.uid, { parent, index })
      visit(child)
    })
  visit(outline)
  return { parents, rects: new Map(elements.map(({ uid, rect }) => [uid, rect])) }
}

/** Room for a removed element, in front of the one that came after it or at the end of its box. */
function makeRoom(uid: string, rect: Rect, old: OldPage, registry: Registry): Hold | null {
  const seat = old.parents.get(uid)
  if (!seat) return null
  const later = seat.parent.inside.slice(seat.index + 1)
  const next = later.find((branch) => old.rects.has(branch.uid))
  const heir = later.find((branch) => old.rects.has(branch.uid) && registry.node(branch.uid))
  const anchor = registry.node(heir ? heir.uid : seat.parent.uid)
  if (!isStyled(anchor)) return null
  const after = next && old.rects.get(next.uid)!
  // Something in the same line makes room to the side.
  const aside = after !== undefined && Math.abs(after.y - rect.y) < rect.height / 2
  const room = after ? (aside ? after.x - rect.x : after.y - rect.y) : rect.height
  if (room <= 0) return null
  const property = heir ? (aside ? "margin-left" : "margin-top") : "padding-bottom"
  const size = () => {
    const box = anchor.getBoundingClientRect()
    return heir ? (aside ? box.x : box.y) : box.height
  }
  // Others make room at the same place, so only this part is added and taken away again.
  const add = (length: number) => {
    const now = Number.parseFloat(getComputedStyle(anchor).getPropertyValue(property)) || 0
    anchor.style.setProperty(property, `${now + length}px`, "important")
  }
  const start = size()
  add(room)
  // Margins that collapse into each other leave less room than was asked for.
  const missing = room - (size() - start)
  if (Math.abs(missing) >= 1) add(missing)
  const total = room + missing
  const place = heir && old.rects.get(heir.uid)!
  return {
    release: () => add(-total),
    gone() {
      const box = anchor.getBoundingClientRect()
      if (place)
        return {
          x: box.x + window.scrollX - (place.x - rect.x),
          y: box.y + window.scrollY - (place.y - rect.y),
        }
      return { x: rect.x, y: box.bottom + window.scrollY - total }
    },
  }
}

/** Put the elements of a change back into their old look, in the page itself. */
export function rewind(change: TargetChange, registry: Registry, old: OldPage): Hold {
  const leave = actionOf(change, "leave")
  if (leave) return makeRoom(change.uid, leave.rect, old, registry) ?? { release() {} }
  const styles = new Styles()
  let restore: (() => void) | null = null
  const target = registry.node(change.uid)
  const opaque: readonly string[] = OPAQUE_NAMES
  if (isStyled(target))
    for (const action of change.actions) {
      if (action.kind === "text") restore = rewrite(target, action.before)
      else if (action.kind === "appear") styles.set(target, { display: "none" })
      else if (action.kind === "resize")
        styles.set(target, {
          "box-sizing": "border-box",
          width: `${action.from.width}px`,
          height: `${action.from.height}px`,
        })
      else if (action.kind === "move") styles.set(target, back(action.from, action.to))
      else if (action.kind === "reflow")
        for (const { uid, from, to } of action.items) {
          const item = registry.node(uid)
          if (isStyled(item)) styles.set(item, back(from, to))
        }
      else if (action.kind !== "style") continue
      else if (action.property === "transform" || action.property === "sweep") {
        const names = action.property === "sweep" ? SWEEP_PROPERTIES : TRANSFORMS
        const values = action.from.split(JOIN)
        styles.set(target, Object.fromEntries(names.map((name, i) => [name, values[i] ?? ""])))
      } else if (!opaque.includes(action.property) && action.from !== "")
        styles.set(target, { [kebab(action.property)]: action.from })
    }
  return {
    release() {
      restore?.()
      styles.release()
    },
  }
}

const back = (from: Rect, to: Rect) => ({ translate: `${from.x - to.x}px ${from.y - to.y}px` })
