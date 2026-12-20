import { expect, test } from "vitest"
import { matchFrames } from "../../src/runtime/matcher"
import { frame, rect, snap } from "./frames"

const ids = (result: ReturnType<typeof matchFrames>) =>
  result.pairs.map(({ before, after }) => [before.uid, after.uid])

test("surviving nodes match by identity even when everything else changed", () => {
  const a = snap("a", { text: "Old" })
  const b = snap("a", { text: "New", parentKey: "other", rect: rect(900, 900) })
  expect(ids(matchFrames(frame(a), frame(b)))).toEqual([["a", "a"]])
})

test("a recycled node with another tag is not the same element", () => {
  const result = matchFrames(frame(snap("a", { tag: "a" })), frame(snap("a", { tag: "button" })))
  expect(result.pairs).toEqual([])
})

test("a remounted element matches by unique id, then by context", () => {
  const before = frame(
    snap("a", { domId: "cta", text: "Go" }),
    snap("b", { tag: "h1", parentKey: "main:0", text: "Title" }),
  )
  const after = frame(
    snap("x", { domId: "cta", text: "Start", parentKey: "elsewhere" }),
    snap("y", { tag: "h1", parentKey: "main:0", text: "New title" }),
  )
  expect(ids(matchFrames(before, after))).toEqual([
    ["a", "x"],
    ["b", "y"],
  ])
})

test("duplicate ids are not treated as unique", () => {
  const before = frame(
    snap("a", { domId: "x", parentKey: "p" }),
    snap("b", { domId: "x", parentKey: "q" }),
  )
  const after = frame(snap("c", { domId: "x", parentKey: "r" }))
  expect(matchFrames(before, after).pairs).toEqual([])
})

test("remounted look-alike buttons stay unmatched", () => {
  const twin = { text: "Choose plan" }
  const before = frame(
    snap("a", { ...twin, slot: 0, rect: rect(0, 0) }),
    snap("b", { ...twin, slot: 1, rect: rect(120, 0) }),
  )
  const after = frame(
    snap("c", { ...twin, slot: 0, rect: rect(500, 0) }),
    snap("d", { ...twin, slot: 1, rect: rect(620, 0) }),
  )
  const result = matchFrames(before, after)
  expect(result.pairs).toEqual([])
  expect(result.removed).toHaveLength(2)
})

test("ties and weak scores are rejected", () => {
  const before = frame(snap("a", { text: "One", neighbors: "x|" }))
  const tie = frame(
    snap("b", { text: "Two", neighbors: "x|", rect: rect(500, 0) }),
    snap("c", { text: "Three", neighbors: "x|", rect: rect(800, 0) }),
  )
  expect(matchFrames(before, tie).pairs).toEqual([])
  const weak = frame(
    snap("d", { text: "One", parentKey: "z", neighbors: "q|", slot: 4, rect: rect(500, 0) }),
  )
  expect(matchFrames(before, weak).pairs).toEqual([])
})
