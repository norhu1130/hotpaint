import { expect, test } from "vitest"
import { graphemes } from "../../src/overlay/typing"

test("graphemes stay whole and shaped scripts are not split", () => {
  expect(graphemes("만들기 👩🏽‍💻")).toEqual(["만", "들", "기", " ", "👩🏽‍💻"])
  expect(graphemes("مرحبا")).toBeNull()
})
