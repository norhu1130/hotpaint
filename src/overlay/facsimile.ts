import { isClear } from "../runtime/css"
import { toViewport } from "../runtime/snapshot"
import { JOIN, type Rect, type Snapshot } from "../runtime/types"
import { place } from "./box"

export const TEXT_STYLES = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "fontStretch",
  "fontKerning",
  "fontFeatureSettings",
  "fontVariationSettings",
  "letterSpacing",
  "wordSpacing",
  "textTransform",
  "textShadow",
  "textDecorationLine",
  "textDecorationColor",
  "textDecorationStyle",
  "textDecorationThickness",
  "textUnderlineOffset",
  "direction",
  "color",
] as const

const BOX_STYLES = [
  "backgroundColor",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "borderTopStyle",
  "borderRightStyle",
  "borderBottomStyle",
  "borderLeftStyle",
  "borderTopColor",
  "borderRightColor",
  "borderBottomColor",
  "borderLeftColor",
  "borderTopLeftRadius",
  "borderTopRightRadius",
  "borderBottomRightRadius",
  "borderBottomLeftRadius",
  "boxShadow",
  "outlineColor",
  "outlineStyle",
  "outlineWidth",
  "outlineOffset",
] as const

export function isOpaque(color: string): boolean {
  if (color === "transparent") return false
  const alpha = color.includes("/")
    ? color.split("/")[1]
    : color.startsWith("rgba")
      ? color.split(",")[3]
      : "1"
  return Number.parseFloat(alpha ?? "0") >= 1
}

const PLAIN_TRANSFORM = /^(none|matrix\(1, 0, 0, 1, [^)]+\))$/

/**
 * The flat color behind an element, or null when it cannot be reproduced: images,
 * translucency, filters, scaling, or anything overlapping the target.
 */
export function surfaceOf(target: Element, include: boolean): string | null {
  let color: string | null = null
  for (let node: Element | null = target; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (style.opacity !== "1" || style.filter !== "none" || style.mixBlendMode !== "normal")
      return null
    if (!PLAIN_TRANSFORM.test(style.transform)) return null
    if (color || (node === target && !include)) continue
    if (style.backgroundImage !== "none") return null
    if (isOpaque(style.backgroundColor)) color = style.backgroundColor
    else if (!isClear(style.backgroundColor)) return null
  }
  if (!color) {
    const scheme = getComputedStyle(document.documentElement).colorScheme
    if (scheme.includes("dark")) return null
    color = "rgb(255, 255, 255)"
  }
  return isUnobstructed(target) ? color : null
}

function isUnobstructed(target: Element): boolean {
  const box = target.getBoundingClientRect()
  const points = [0.02, 0.5, 0.98].map((at) => [
    box.left + box.width * at,
    box.top + box.height / 2,
  ])
  return points.every(([x, y]) =>
    document
      .elementsFromPoint(x!, y!)
      .every(
        (element) =>
          element.contains(target) ||
          target.contains(element) ||
          element.tagName === "HOTPAINT-OVERLAY",
      ),
  )
}

export type TextMetrics = {
  /** Glyph box in viewport coordinates. */
  glyphs: Rect
  /** Area available to text. */
  content: Rect
  align: "left" | "center" | "right"
}

/** Measure a single-line text leaf. Null means it must not be split or copied. */
export function measureText(element: Element): TextMetrics | null {
  if (element.childElementCount > 0 || !element.textContent?.trim()) return null
  const range = document.createRange()
  range.selectNodeContents(element)
  const rects = [...range.getClientRects()].filter((rect) => rect.width > 0)
  const first = rects[0]
  if (!first || rects.some((rect) => Math.abs(rect.top - first.top) > 1)) return null
  const glyphs = range.getBoundingClientRect()
  const box = element.getBoundingClientRect()
  const style = getComputedStyle(element)
  if (style.writingMode !== "horizontal-tb") return null
  const side = (name: string) => Number.parseFloat(style.getPropertyValue(name)) || 0
  const left = box.left + side("border-left-width") + side("padding-left")
  const right = box.right - side("border-right-width") - side("padding-right")
  const gapLeft = glyphs.left - left
  const gapRight = right - glyphs.right
  const align =
    gapLeft > 1.5 && Math.abs(gapLeft - gapRight) <= 2 ? "center" : gapLeft > 1.5 ? "right" : "left"
  return {
    glyphs: { x: glyphs.x, y: glyphs.y, width: glyphs.width, height: glyphs.height },
    content: { x: left, y: glyphs.y, width: right - left, height: glyphs.height },
    align,
  }
}

/**
 * An inert line of text that lands on the same pixels as the original. `old` replaces
 * single styles with measured earlier values.
 */
export function textLine(
  element: Element,
  metrics: TextMetrics,
  origin: { x: number; y: number },
  old: Partial<Record<(typeof TEXT_STYLES)[number], string>> = {},
) {
  const line = document.createElement("div")
  line.className = "line"
  const computed = getComputedStyle(element)
  for (const name of TEXT_STYLES) line.style[name] = old[name] || computed[name]
  line.style.textAlign = metrics.align
  line.style.lineHeight = `${metrics.glyphs.height}px`
  place(line, {
    ...metrics.content,
    x: metrics.content.x - origin.x,
    y: metrics.content.y - origin.y,
  })
  return line
}

/** A line of text or an empty box, without a background image: what `boxFacsimile` can draw. */
function isSimple(element: Element, metrics: TextMetrics | null): boolean {
  // A box without any content can be copied as well. One with children cannot.
  const empty = element.childElementCount === 0 && !element.textContent?.trim()
  if (!metrics && !(empty && element instanceof HTMLElement && !element.matches("img,hr")))
    return false
  return getComputedStyle(element).backgroundImage === "none"
}

/** A copy of the element can stand in for it, on a surface that can be painted over. */
export const canCopy = (element: Element) =>
  isSimple(element, measureText(element)) && surfaceOf(element, false) !== null

/** Its one line of text can be painted over and written again. */
export const canCover = (element: Element) =>
  measureText(element) !== null && surfaceOf(element, true) !== null

/** An inert copy of a simple box such as a button. Never clones nodes, ids or handlers. */
export function boxFacsimile(element: Element, text: string): HTMLElement | null {
  const metrics = measureText(element)
  if (!isSimple(element, metrics)) return null
  const computed = getComputedStyle(element)
  const box = element.getBoundingClientRect()
  const proxy = document.createElement("div")
  proxy.className = "proxy"
  for (const name of BOX_STYLES) proxy.style[name] = computed[name]
  place(proxy, box)
  if (!metrics) return proxy
  // Absolute children are positioned from the padding edge, inside the border.
  const line = textLine(element, metrics, {
    x: box.x + (Number.parseFloat(computed.borderLeftWidth) || 0),
    y: box.y + (Number.parseFloat(computed.borderTopWidth) || 0),
  })
  line.textContent = text
  proxy.append(line)
  return proxy
}

export function maskFor(rect: Rect, color: string): HTMLElement {
  const mask = document.createElement("div")
  mask.className = "mask"
  mask.style.background = color
  place(mask, rect)
  return mask
}

const UNTURNED = ["none", "none", "none", "none"].join(JOIN)
const GHOST_TEXT = [
  "color",
  "fontWeight",
  "fontSize",
  "fontFamily",
  "fontStyle",
  "letterSpacing",
  "wordSpacing",
  "lineHeight",
  "textTransform",
  "textAlign",
  "textDecorationLine",
  "textShadow",
  "padding",
] as const

/**
 * What is left of elements that are gone: their boxes and their own words, drawn from what
 * was measured while they were there. Pictures, drawings and turned elements are left out.
 */
export function ghostOf(snapshots: Snapshot[]): HTMLElement {
  const ghost = document.createElement("div")
  ghost.className = "layer"
  const parents = new Set(snapshots.map((snapshot) => snapshot.ancestor))
  for (const { uid, rect, styles, text } of snapshots) {
    if (styles.transform !== UNTURNED || styles.source !== "") continue
    const piece = document.createElement("div")
    piece.className = "proxy piece"
    place(piece, toViewport(rect))
    piece.style.backgroundColor = styles.backgroundColor
    piece.style.borderRadius = styles.borderRadius
    piece.style.boxShadow = styles.boxShadow
    piece.style.opacity = styles.opacity
    // An unpainted border was measured without a color.
    if (styles.borderColor !== "") {
      piece.style.borderStyle = "solid"
      piece.style.borderWidth = styles.borderWidth
      piece.style.borderColor = styles.borderColor
    }
    // Words around child elements cannot be put back where they were.
    if (text !== "" && !parents.has(uid)) {
      for (const name of GHOST_TEXT) piece.style[name] = styles[name]
      piece.textContent = text
    }
    ghost.append(piece)
  }
  return ghost
}

const BLOCK_STYLES = [
  "lineHeight",
  "textAlign",
  "textIndent",
  "whiteSpace",
  "wordBreak",
  "overflowWrap",
  "hyphens",
] as const

const INLINE_STYLES = ["backgroundColor", "padding", "borderRadius", "verticalAlign"] as const

/**
 * The words of an element as they were, with its inline children such as bold words in
 * between. `oldOf` gives the earlier value of a text node. Null when a child is more than a
 * few words in a line, or when no earlier value is known.
 */
function oldContent(
  element: Element,
  oldOf: (node: Text) => string | undefined,
): (string | HTMLElement)[] | null {
  let known = false
  const wordsOf = (node: Text) => {
    const old = oldOf(node)
    if (old !== undefined && old !== node.data) known = true
    return old ?? node.data
  }
  const content: (string | HTMLElement)[] = []
  for (const node of element.childNodes) {
    if (node instanceof Text) content.push(wordsOf(node))
    else if (node instanceof Element) {
      const computed = getComputedStyle(node)
      if (computed.display !== "inline" || node.childElementCount > 0) return null
      const span = document.createElement("span")
      for (const name of TEXT_STYLES) span.style[name] = computed[name]
      for (const name of INLINE_STYLES) span.style[name] = computed[name]
      span.textContent = [...node.childNodes]
        .map((child) => (child instanceof Text ? wordsOf(child) : ""))
        .join("")
      content.push(span)
    }
  }
  return known ? content : null
}

/**
 * Old text of several lines, over a patch that hides the new text. Null when the old words
 * cannot be put together again, or on a surface that cannot be painted over.
 */
export function blockCover(
  element: Element,
  text: string,
  oldHeight: number,
  oldOf: (node: Text) => string | undefined = () => undefined,
): HTMLElement | null {
  if (!element.textContent?.trim()) return null
  const content = element.childElementCount > 0 ? oldContent(element, oldOf) : [text]
  if (!content) return null
  const surface = surfaceOf(element, true)
  const computed = getComputedStyle(element)
  if (!surface || computed.writingMode !== "horizontal-tb") return null
  const box = element.getBoundingClientRect()
  const side = (name: string) => Number.parseFloat(computed.getPropertyValue(name)) || 0
  const left = side("border-left-width") + side("padding-left")
  const top = side("border-top-width") + side("padding-top")
  const width = box.width - left - side("border-right-width") - side("padding-right")
  const height = box.height - top - side("border-bottom-width") - side("padding-bottom")
  const covered = Math.min(height, height + oldHeight - box.height)
  if (width <= 0 || covered <= 0) return null
  // Where the old text was shorter, the rest of the new text is kept out of sight by the
  // element itself, see `travelOf`.
  const mask = maskFor({ x: box.x + left, y: box.y + top, width, height: covered }, surface)
  mask.style.overflow = "visible"
  const block = document.createElement("div")
  block.className = "block"
  for (const name of TEXT_STYLES) block.style[name] = computed[name]
  for (const name of BLOCK_STYLES) block.style[name] = computed[name]
  block.style.width = `${width}px`
  block.append(...content)
  mask.append(block)
  return mask
}
