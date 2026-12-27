import { expect, test } from "vitest"
import { isBetween } from "../../src/runtime/rules"

const rules = (...selectors: string[]) => new Map(selectors.map((selector) => [selector, ""]))
const used =
  (...names: string[]) =>
  (selector: string) =>
    names.includes(selector)

test("elements wait for the class names of a new stylesheet", () => {
  // CSS Modules: the name has a hash of the contents.
  const [old, now] = [rules("._look_1a_1"), rules("._look_2b_1")]
  expect(isBetween(old, now, used("._look_1a_1"))).toBe(true)
  expect(isBetween(old, now, used("._look_2b_1"))).toBe(false)
  // Tailwind: the unused class goes and the new one comes.
  const wind = rules(".p-4", ".bg-\\[\\#fff\\]")
  expect(isBetween(rules(".p-4", ".w-1\\/2"), wind, used(".p-4", ".w-1\\/2"))).toBe(true)
})

test("a rule that is only taken away or added is a change to look at", () => {
  expect(isBetween(rules(".a", ".b"), rules(".a"), used(".a", ".b"))).toBe(false)
  expect(isBetween(rules(".a"), rules(".a", ".b"), used(".a"))).toBe(false)
  expect(isBetween(rules(".a"), rules(".a:hover", ".a"), used(".a"))).toBe(false)
})
