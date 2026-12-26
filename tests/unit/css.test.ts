import { expect, test } from "vitest"
import { isClear } from "../../src/runtime/css"

test("a color that paints nothing is recognized in every notation", () => {
  for (const color of [
    "transparent",
    "rgba(0, 0, 0, 0)",
    "rgba(255, 255, 255, 0)",
    "oklab(0 0 0 / 0)",
    "oklch(0.5 0.1 200 / 0)",
    "color(srgb 1 1 1 / 0)",
  ])
    expect(isClear(color), color).toBe(true)
  for (const color of [
    "rgb(0, 0, 0)",
    "rgba(0, 0, 0, 0.5)",
    "oklab(0 0 0 / 0.05)",
    "oklch(0.2 0 0)",
    "lab(0 0 0)",
  ])
    expect(isClear(color), color).toBe(false)
})
