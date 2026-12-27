import { isClear, px } from "../runtime/css"
import { toViewport } from "../runtime/snapshot"
import { JOIN, SWEEP_TEXT_PROPERTIES, UNTURNED, type Rect, type Snapshot } from "../runtime/types"
import { place } from "./box"

export const TEXT_STYLES = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "fontStretch",
  "fontKerning",
  "fontOpticalSizing",
  "fontVariantCaps",
  "fontVariantEastAsian",
  "fontVariantLigatures",
  "fontVariantNumeric",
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

/** Measured earlier values, for a copy that shows the old look. */
export type OldStyles = Partial<Record<(typeof TEXT_STYLES)[number], string>>

/** Letters are a little bolder on a Mac without this, and many pages set it. */
const smoothAs = (copy: HTMLElement, computed: CSSStyleDeclaration) =>
  copy.style.setProperty(
    "-webkit-font-smoothing",
    computed.getPropertyValue("-webkit-font-smoothing"),
  )

/** Gives a copy these styles. Returns the values they replace. */
export function wear(copy: HTMLElement, styles: OldStyles): OldStyles {
  const worn: OldStyles = {}
  for (const name of TEXT_STYLES) {
    const value = styles[name]
    if (!value) continue
    worn[name] = copy.style[name]
    copy.style[name] = value
    // The fill of a copy is set, and would win over its color.
    if (name === "color" && copy.style.getPropertyValue("-webkit-background-clip") !== "text")
      copy.style.setProperty("-webkit-text-fill-color", value)
  }
  return worn
}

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

/** What is drawn on top looks like what this element draws: no translucency, filter or scaling. */
const isPlain = (style: CSSStyleDeclaration) =>
  style.opacity === "1" &&
  style.filter === "none" &&
  style.mixBlendMode === "normal" &&
  PLAIN_TRANSFORM.test(style.transform)

/**
 * The flat color behind an element, or null when it cannot be reproduced: images,
 * translucency, filters, scaling, or anything overlapping the target.
 */
export function surfaceOf(target: Element, include: boolean): string | null {
  let color: string | null = null
  for (let node: Element | null = target; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (!isPlain(style)) return null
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

/** The page at three points across the element, each from top to bottom. */
function layersAt(target: Element): Element[][] {
  const box = target.getBoundingClientRect()
  return [0.02, 0.5, 0.98].map((at) =>
    document
      .elementsFromPoint(box.left + box.width * at, box.top + box.height / 2)
      .filter((element) => element.tagName !== "HOTPAINT-OVERLAY"),
  )
}

const isRelated = (element: Element, target: Element) =>
  element.contains(target) || target.contains(element)

const isUnobstructed = (target: Element) =>
  layersAt(target).every((layers) => layers.every((element) => isRelated(element, target)))

/** Words drawn on top look the same as the element's own, whatever is painted behind them. */
export function isOnTop(target: Element): boolean {
  for (let node: Element | null = target; node; node = node.parentElement)
    if (!isPlain(getComputedStyle(node))) return false
  return layersAt(target).every(([top]) => !top || isRelated(top, target))
}

/** The background of the element shows only through its letters, such as a gradient. */
export const isPaintedText = (style: CSSStyleDeclaration) =>
  style.getPropertyValue("-webkit-background-clip") === "text"

/**
 * Gives a copy of the words the same paint as the original: a fill of its own, or the
 * background behind the letters, which has to keep the size and place it has on the element.
 * `at` is where the copy stands. False for a background that is sized or placed by itself.
 */
export function paintText(copy: HTMLElement, element: Element, at: { x: number; y: number }) {
  const style = getComputedStyle(element)
  copy.style.setProperty(
    "-webkit-text-fill-color",
    style.getPropertyValue("-webkit-text-fill-color"),
  )
  if (!isPaintedText(style)) return true
  if (style.backgroundSize !== "auto" || !/^0% 0%$/.test(style.backgroundPosition)) return false
  const box = element.getBoundingClientRect()
  const side = (name: string) => Number.parseFloat(style.getPropertyValue(name)) || 0
  const left = side("border-left-width")
  const top = side("border-top-width")
  const width = box.width - left - side("border-right-width")
  const height = box.height - top - side("border-bottom-width")
  copy.style.backgroundColor = style.backgroundColor
  copy.style.backgroundImage = style.backgroundImage
  copy.style.backgroundSize = `${width}px ${height}px`
  copy.style.backgroundPosition = `${box.x + left - at.x}px ${box.y + top - at.y}px`
  copy.style.setProperty("-webkit-background-clip", "text")
  return true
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
 * The same for the words next to an icon: the only text of an element whose other children
 * have none.
 */
export function measureLabel(element: Element): TextMetrics | null {
  if (element.childElementCount === 0) return measureText(element)
  if ([...element.children].some((child) => child.textContent?.trim())) return null
  const words = [...element.childNodes].filter(
    (node) => node instanceof Text && node.data.trim() !== "",
  )
  if (words.length !== 1 || getComputedStyle(element).writingMode !== "horizontal-tb") return null
  const range = document.createRange()
  range.selectNodeContents(words[0]!)
  const rects = [...range.getClientRects()].filter((rect) => rect.width > 0)
  if (rects.length !== 1) return null
  const { x, y, width, height } = rects[0]!
  const glyphs = { x, y, width, height }
  return { glyphs, content: glyphs, align: "left" }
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
  smoothAs(line, computed)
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

/** Without a color it hides nothing, and the element has to do that itself. */
export function maskFor(rect: Rect, color: string | null): HTMLElement {
  const mask = document.createElement("div")
  mask.className = "mask"
  if (color) mask.style.background = color
  place(mask, rect)
  return mask
}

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
  for (const { uid, rect, styles, text, words } of snapshots) {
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
    // Words around child elements can only be put back where they were seen.
    if (text !== "" && (words || !parents.has(uid))) {
      for (const name of GHOST_TEXT) piece.style[name] = styles[name]
      const drawn = styles.sweepText.split(JOIN)
      SWEEP_TEXT_PROPERTIES.forEach((name, i) => piece.style.setProperty(name, drawn[i] ?? ""))
      if (words) piece.append(wordsAt(words, rect, styles.borderWidth, text))
      else {
        piece.textContent = text
        if (isOneLine(rect, styles)) piece.style.whiteSpace = "nowrap"
      }
    }
    ghost.append(piece)
  }
  return ghost
}

/** The copy of a line can need a hair more room than there was. It may not break for that. */
function isOneLine({ height }: Rect, styles: Snapshot["styles"]): boolean {
  const [top = 0, , bottom = top] = styles.padding.split(" ").map(px)
  const line = px(styles.lineHeight) || px(styles.fontSize) * 1.2
  return height - top - bottom < line * 1.6
}

function wordsAt(words: Rect, box: Rect, border: string, text: string): HTMLElement {
  const [top = 0, right = top, , left = right] = border.split(" ").map(px)
  const line = document.createElement("div")
  line.className = "line"
  line.textContent = text
  line.style.lineHeight = `${words.height}px`
  line.style.left = `${words.x - box.x - left}px`
  line.style.top = `${words.y - box.y - top}px`
  return line
}

const BLOCK_STYLES = [
  "lineHeight",
  "textAlign",
  "textIndent",
  "whiteSpace",
  "textWrap",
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
 * Old text of several lines, over a patch of the given color that hides the new text. Null
 * when the old words cannot be put together again. Without a color the new text has to be
 * hidden by itself, which only works for an element without others in it.
 */
export function blockCover(
  element: Element,
  text: string,
  oldHeight: number,
  oldOf: (node: Text) => string | undefined,
  surface: string | null,
  old: OldStyles = {},
): { mask: HTMLElement; block: HTMLElement; fresh: OldStyles } | null {
  if (!element.textContent?.trim()) return null
  if (!surface && element.childElementCount > 0) return null
  const content = element.childElementCount > 0 ? oldContent(element, oldOf) : [text]
  if (!content) return null
  const computed = getComputedStyle(element)
  if (computed.writingMode !== "horizontal-tb") return null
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
  smoothAs(block, computed)
  for (const name of BLOCK_STYLES) block.style[name] = computed[name]
  block.style.width = `${width}px`
  if (!surface && !paintText(block, element, { x: box.x + left, y: box.y + top })) return null
  const fresh = wear(block, old)
  block.append(...content)
  mask.append(block)
  return { mask, block, fresh }
}
