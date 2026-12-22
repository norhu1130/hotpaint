import { expect, test } from "vitest"
import { joinShifts, ownMoves } from "../../src/overlay/travel"

test("an element that is carried by the one around it needs no move of its own", () => {
  const { own: moves } = ownMoves([
    { uid: "card", wanted: { x: 0, y: -40 } },
    { uid: "title", ancestor: "card", wanted: { x: 0, y: -40 } },
  ])
  expect([...moves]).toEqual([["card", { x: 0, y: -40 }]])
})

test("an element gets what is still missing after the one around it moved", () => {
  const { own: moves } = ownMoves([
    { uid: "title", ancestor: "card", wanted: { x: 10, y: -40 } },
    { uid: "card", wanted: { x: 0, y: -40 } },
  ])
  expect(moves.get("title")).toEqual({ x: 10, y: 0 })
})

test("inside an element that goes along with nothing, each one moves by itself", () => {
  const { own: moves } = ownMoves([
    { uid: "card", wanted: null },
    { uid: "title", ancestor: "card", wanted: { x: 0, y: -40 } },
    { uid: "note", ancestor: "card", wanted: { x: 0, y: -40 } },
  ])
  expect([...moves.keys()]).toEqual(["title", "note"])
})

test("an element that stands where it should is not touched", () => {
  expect(ownMoves([{ uid: "a", wanted: { x: 0.2, y: 0 } }]).own.size).toBe(0)
})

test("what goes along with the one around it is as far from its place as that one", () => {
  const { own, total } = ownMoves([
    { uid: "card", wanted: { x: 0, y: -40 } },
    { uid: "new", ancestor: "card", wanted: null },
  ])
  expect(own.has("new")).toBe(false)
  expect(total.get("new")).toEqual({ x: 0, y: -40 })
})

test("two edits in a row are as far apart as both together", () => {
  const shift = (uid: string, dy: number) => ({ uid, dx: 0, dy, dw: 0, dh: 0, box: false })
  const joined = joinShifts([shift("a", 10), shift("b", 5)], [shift("a", 20), shift("c", 7)])
  expect(joined.map(({ uid, dy }) => [uid, dy])).toEqual([
    ["a", 30],
    ["b", 5],
    ["c", 7],
  ])
})
