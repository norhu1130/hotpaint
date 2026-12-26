import type { Rect } from "./types"

/** Whether a computed color paints nothing at all, also as `oklab(0 0 0 / 0)`. */
export const isClear = (color: string) =>
  /^(transparent|rgba\([^)]*, 0\)|[\w-]+\([^)]*\/ 0%?\))$/.test(color)

/** The number in front of a computed length. A keyword such as `auto` counts as nothing. */
export const px = (value: string | undefined) => Number.parseFloat(value ?? "") || 0

export const centerOf = (rect: Rect) => ({
  x: rect.x + rect.width / 2,
  y: rect.y + rect.height / 2,
})
