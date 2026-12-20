import { describe, expect, test } from "vitest"
import { diffFrames, foldChange, onlyDigitsDiffer } from "../../src/runtime/diff"
import type { Snapshot } from "../../src/runtime/types"
import { frame, rect, snap } from "./frames"

const styles = (over: Partial<Snapshot["styles"]>) => ({ ...snap("").styles, ...over })
const summary = (before: Snapshot[], after: Snapshot[]) =>
  diffFrames(frame(...before), frame(...after)).map((change) => [
    change.uid,
    ...change.actions.map((action) => action.kind),
  ])

const section = snap("section", { tag: "section", parentKey: "main:0", rect: rect(0, 0, 800, 300) })
const h1 = snap("h1", {
  tag: "h1",
  parentKey: "main:0>section:0",
  ancestor: "section",
  text: "Build faster",
  rect: rect(20, 20, 760, 60),
  styles: styles({ fontSize: "40px" }),
})
const p = snap("p", {
  tag: "p",
  parentKey: "main:0>section:0",
  ancestor: "section",
  text: "Ship",
  rect: rect(20, 80, 760, 24),
})
const cta = snap("cta", { text: "Get started", ancestor: "section", rect: rect(20, 110, 120, 48) })

describe("single edits", () => {
  test("text", () => {
    expect(
      summary([section, h1, p, cta], [section, { ...h1, text: "Build more" }, p, cta]),
    ).toEqual([["h1", "text"]])
  })
  test("a lone button moving inside a stable parent", () => {
    expect(
      summary([section, h1, p, cta], [section, h1, p, { ...cta, rect: rect(660, 110, 120, 48) }]),
    ).toEqual([["cta", "move"]])
  })
  test("color", () => {
    const after = { ...cta, styles: styles({ backgroundColor: "rgb(79, 70, 229)" }) }
    expect(summary([section, h1, p, cta], [section, h1, p, after])).toEqual([["cta", "style"]])
  })
  test("movement below the threshold is ignored", () => {
    expect(summary([cta], [{ ...cta, rect: rect(23, 110, 120, 48) }])).toEqual([])
  })
})

describe("cascades", () => {
  test("a larger heading does not drag what it pushes down", () => {
    const after = [
      { ...section, rect: rect(0, 0, 800, 324) },
      { ...h1, rect: rect(20, 20, 760, 84), styles: styles({ fontSize: "56px" }) },
      { ...p, rect: rect(20, 104, 760, 24) },
      { ...cta, rect: rect(20, 134, 120, 48) },
    ]
    const result = summary([section, h1, p, cta], after)
    expect(result).toHaveLength(1)
    expect(result[0]![0]).toBe("h1")
    expect(result[0]).toContain("style")
  })
  test("longer text in a row does not drag its neighbor", () => {
    const a = snap("a", { text: "Go", rect: rect(0, 0, 60) })
    const b = snap("b", { text: "Stop", rect: rect(70, 0, 60), slot: 1 })
    expect(
      summary(
        [a, b],
        [
          { ...a, text: "Go now", rect: rect(0, 0, 100) },
          { ...b, rect: rect(110, 0, 60) },
        ],
      ),
    ).toEqual([["a", "text"]])
  })
  test("children travel with their parent", () => {
    const after = [section, h1, p, cta].map((item) => ({
      ...item,
      rect: { ...item.rect, x: item.rect.x + 50 },
    }))
    expect(summary([section, h1, p, cta], after)).toEqual([["section", "move"]])
  })
  test("content inserted above is not a set of moves", () => {
    const added = snap("new", { tag: "p", text: "Hello", rect: rect(20, 20, 760, 24) })
    const after = [
      added,
      ...[h1, p, cta].map((item) => ({ ...item, rect: { ...item.rect, y: item.rect.y + 24 } })),
    ]
    expect(summary([h1, p, cta], after)).toEqual([])
  })
  test("an inherited color belongs to the outermost element", () => {
    const red = styles({ color: "rgb(255, 0, 0)" })
    expect(
      summary(
        [section, p],
        [
          { ...section, styles: red },
          { ...p, styles: red },
        ],
      ),
    ).toEqual([["section", "style"]])
  })
  test("inline links do not compete with the paragraph that contains them", () => {
    const big = styles({ fontSize: "24px" })
    const link = snap("a", { tag: "a", ancestor: "p", text: "Docs", rect: rect(200, 80, 50, 20) })
    const other = snap("b", { tag: "a", ancestor: "p", text: "Learn", rect: rect(300, 80, 50, 20) })
    const after = [
      { ...p, rect: rect(20, 80, 760, 60), styles: big },
      { ...link, rect: rect(280, 80, 75, 30), styles: big },
      { ...other, rect: rect(20, 110, 75, 30), styles: big },
    ]
    expect(summary([p, link, other], after).map(([uid]) => uid)).toEqual(["p"])
  })
  test("a title that only follows the width of the text below it is not an edit", () => {
    const title = snap("t", { tag: "h3", text: "Rye", rect: rect(0, 0, 130, 28) })
    const note = snap("n", { tag: "p", text: "at 9 am", slot: 1, rect: rect(0, 28, 130, 24) })
    const after = [
      { ...title, rect: rect(0, 0, 138, 28) },
      { ...note, text: "at 11 am", rect: rect(0, 28, 138, 24) },
    ]
    expect(summary([title, note], after)).toEqual([["n", "text"]])
  })
  test("a narrower section is the focus, not its children", () => {
    const after = [
      { ...section, rect: rect(50, 0, 700, 300) },
      { ...h1, rect: rect(70, 20, 660, 60) },
      { ...p, rect: rect(70, 80, 660, 24) },
      { ...cta, rect: rect(70, 110, 120, 48) },
    ]
    expect(summary([section, h1, p, cta], after)).toEqual([["section", "resize"]])
  })
})

test("hover changes and scrolled sticky elements are not edits", () => {
  const hovered = { ...cta, interaction: "100", styles: styles({ backgroundColor: "red" }) }
  expect(summary([cta], [hovered])).toEqual([])
  const sticky = { ...cta, pinned: true }
  expect(
    summary([sticky], [{ ...sticky, rect: rect(20, 400, 120, 48), scroll: { x: 0, y: 290 } }]),
  ).toEqual([])
})

test("counters are recognized", () => {
  expect(onlyDigitsDiffer("Updated 3 times", "Updated 14 times")).toBe(true)
  expect(onlyDigitsDiffer("Build faster", "Build 2x faster")).toBe(false)
})

test("folding keeps the earliest before and the latest after", () => {
  const [first] = diffFrames(frame(h1), frame({ ...h1, text: "B" }))
  const [second] = diffFrames(frame({ ...h1, text: "B" }), frame({ ...h1, text: "C" }))
  expect(foldChange(first!, second!)?.actions).toEqual([
    { kind: "text", uid: "h1", before: "Build faster", after: "C" },
  ])
  const [back] = diffFrames(frame({ ...h1, text: "B" }), frame(h1))
  expect(foldChange(first!, back!)).toBeNull()
})
