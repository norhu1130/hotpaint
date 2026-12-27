import { afterEach, expect, test, vi } from "vitest"
import { dim, green, hasColor, withCode } from "../../src/cli/paint"

afterEach(() => vi.unstubAllEnvs())

test("color is for a terminal, unless it is turned off or asked for", () => {
  const [terminal, pipe] = [{ isTTY: true }, { isTTY: false }]
  expect(hasColor(terminal, {})).toBe(true)
  expect(hasColor(pipe, {})).toBe(false)
  expect(hasColor(terminal, { NO_COLOR: "1" })).toBe(false)
  expect(hasColor(terminal, { TERM: "dumb" })).toBe(false)
  expect(hasColor(pipe, { FORCE_COLOR: "1" })).toBe(true)
  expect(hasColor(terminal, { FORCE_COLOR: "0" })).toBe(false)
})

test("a command stands out, and without color the text is as it was", () => {
  vi.stubEnv("NO_COLOR", undefined)
  vi.stubEnv("FORCE_COLOR", "1")
  expect(green("yes")).toBe("\u001b[32myes\u001b[39m")
  expect(withCode("Run `npm run dev` again.", dim)).toBe(
    "\u001b[2mRun \u001b[22m\u001b[36m`npm run dev`\u001b[39m\u001b[2m again.\u001b[22m",
  )
  vi.stubEnv("FORCE_COLOR", "0")
  expect(withCode("Run `npm run dev` again.", dim)).toBe("Run `npm run dev` again.")
})
