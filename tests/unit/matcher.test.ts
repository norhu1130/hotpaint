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

const card = (uid: string, at: number, text: string) =>
  snap(uid, { tag: "h2", parentKey: `main:0>ul:1>li:${at}`, ancestor: `box${uid}`, text })
const box = (uid: string, at: number) =>
  snap(`box${uid}`, { tag: "li", parentKey: "main:0>ul:1", slot: at })

test("an item put into a list without keys is the new one, not every item after it", () => {
  // React keeps the elements and hands the content down: a, b, c show Bread, New, Rye.
  const before = frame(card("a", 0, "Bread"), card("b", 1, "Rye"), card("c", 2, "Rolls"))
  const after = frame(
    card("a", 0, "Bread"),
    card("b", 1, "New"),
    card("c", 2, "Rye"),
    card("d", 3, "Rolls"),
  )
  const result = matchFrames(before, after)
  expect(ids(result)).toEqual([
    ["b", "c"],
    ["c", "d"],
    ["a", "a"],
  ])
  expect(result.inserted.map((item) => item.text)).toEqual(["New"])
  expect(result.removed).toEqual([])
})

test("an item taken out of a list without keys is the one that goes", () => {
  const before = frame(
    card("a", 0, "Bread"),
    card("b", 1, "Rye"),
    card("c", 2, "Rolls"),
    card("d", 3, "Buns"),
  )
  const after = frame(card("a", 0, "Bread"), card("b", 1, "Rolls"), card("c", 2, "Buns"))
  const result = matchFrames(before, after)
  expect(result.removed.map((item) => item.text)).toEqual(["Rye"])
  expect(result.inserted).toEqual([])
})

test("the boxes of a list without keys go with their content", () => {
  const before = frame(box("a", 0), card("a", 0, "Bread"), box("b", 1), card("b", 1, "Rye"))
  const after = frame(
    box("a", 0),
    card("a", 0, "New"),
    box("b", 1),
    card("b", 1, "Bread"),
    box("c", 2),
    card("c", 2, "Rye"),
  )
  const result = matchFrames(before, after)
  expect(result.inserted.map((item) => item.uid).sort()).toEqual(["a", "boxa"])
  expect(ids(result)).toContainEqual(["boxa", "boxb"])
})

test("new words in one item of a list are not taken for a new item", () => {
  const before = frame(card("a", 0, "Bread"), card("b", 1, "Rye"), card("c", 2, "Rolls"))
  const after = frame(card("a", 0, "Bread"), card("b", 1, "Wheat"), card("c", 2, "Rolls"))
  expect(ids(matchFrames(before, after))).toEqual([
    ["a", "a"],
    ["b", "b"],
    ["c", "c"],
  ])
})
