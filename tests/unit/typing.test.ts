import type { Snapshot } from "../../src/runtime/types"
import { expect, test } from "vitest"
import { graphemes, swapOf } from "../../src/overlay/typing"

test("graphemes stay whole and shaped scripts are not split", () => {
  expect(graphemes("만들기 👩🏽‍💻")).toEqual(["만", "들", "기", " ", "👩🏽‍💻"])
  expect(graphemes("مرحبا")).toBeNull()
})

test("in text of several lines only the words that are different are typed", () => {
  const at = (height: number) => ({ rect: { x: 0, y: 0, width: 300, height } }) as Snapshot
  const text = { before: "One loaf of bread a day", after: "One basket of rolls a day" }
  const swap = swapOf({ before: at(40), after: at(40) }, text)!
  expect({ ...swap, after: swap.after.join("") }).toEqual({
    start: "One ",
    before: "loaf of bread ",
    after: "basket of rolls ",
    end: "a day",
  })
  // What needs another line has to make room, and a whole new page of text is not typed.
  expect(swapOf({ before: at(40), after: at(60) }, text)).toBe(null)
  const long = { before: "Short", after: "word ".repeat(60) }
  expect(swapOf({ before: at(40), after: at(40) }, long)).toBe(null)
})
