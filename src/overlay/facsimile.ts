import type { Rect } from "../runtime/types"
import { place } from "./root"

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
    else if (!/^(transparent|rgba\(0, 0, 0, 0\))$/.test(style.backgroundColor)) return null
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

/** An inert copy of a simple box such as a button. Never clones nodes, ids or handlers. */
export function boxFacsimile(element: Element, text: string): HTMLElement | null {
  const metrics = measureText(element)
  // A box without any content can be copied as well. One with children cannot.
  const empty = element.childElementCount === 0 && !element.textContent?.trim()
  if (!metrics && !(empty && element instanceof HTMLElement && !element.matches("img,hr")))
    return null
  const computed = getComputedStyle(element)
  if (computed.backgroundImage !== "none") return null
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
