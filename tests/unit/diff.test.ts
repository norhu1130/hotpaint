import { describe, expect, test } from "vitest"
import { diffFrames, foldChange, onlyDigitsDiffer } from "../../src/runtime/diff"
import type { Frame, Snapshot } from "../../src/runtime/types"
import { frame, rect, snap, stylesOf } from "./frames"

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
  test("a new width does not explain a move in another part of the page", () => {
    const heading = snap("heading", { tag: "h1", parentKey: "main:0", rect: rect(0, 0, 900) })
    const words = (text: string, width: number) =>
      snap("words", {
        tag: "span",
        parentKey: "main:0>h1:0",
        ancestor: "heading",
        text,
        rect: rect(0, 0, width),
      })
    const panel = (x: number) =>
      snap("panel", { tag: "aside", parentKey: "main:0>section:0", rect: rect(x, 200) })
    const changes = diffFrames(
      frame(heading, words("with distributed tracing", 400), panel(100)),
      frame(heading, words("before your users do", 340), panel(400)),
    )
    expect(changes.map((change) => change.uid)).toEqual(["words", "panel"])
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
    expect(summary([h1, p, cta], after)).toEqual([["new", "appear"]])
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

describe("recipes", () => {
  const kinds = (before: Snapshot[], after: Snapshot[], extra: Partial<Frame>[] = []) => {
    const [a, b] = [frame(...before), frame(...after)]
    Object.assign(a, extra[0])
    Object.assign(b, extra[1])
    return diffFrames(a, b).map((change) => [
      change.uid,
      ...change.actions.map((action) => (action.kind === "style" ? action.property : action.kind)),
    ])
  }
  const box = snap("box", { tag: "div", parentKey: "main:0" })

  test("every corner of a radius counts, small differences do not", () => {
    const from = { ...box, styles: styles({ borderRadius: "4px" }) }
    expect(kinds([from], [{ ...box, styles: styles({ borderRadius: "4px 4px 12px" }) }])).toEqual([
      ["box", "borderRadius"],
    ])
    expect(kinds([from], [{ ...box, styles: styles({ borderRadius: "5px" }) }])).toEqual([])
  })
  test("a border that only follows the text color is not a second change", () => {
    const from = styles({ color: "rgb(0, 0, 0)", borderColor: "rgb(0, 0, 0)" })
    const to = styles({ color: "rgb(255, 0, 0)", borderColor: "rgb(255, 0, 0)" })
    expect(kinds([{ ...box, styles: from }], [{ ...box, styles: to }])).toEqual([["box", "color"]])
    const own = styles({ color: "rgb(255, 0, 0)", borderColor: "rgb(0, 0, 255)" })
    expect(kinds([{ ...box, styles: from }], [{ ...box, styles: own }])).toEqual([
      ["box", "color", "borderColor"],
    ])
  })
  test("padding is one change and what is inside does not move on its own", () => {
    const inner = snap("inner", { tag: "p", ancestor: "box", text: "Hi", rect: rect(8, 8, 84, 24) })
    expect(
      kinds(
        [{ ...box, styles: styles({ padding: "8px" }) }, inner],
        [
          { ...box, rect: rect(0, 0, 132, 72), styles: styles({ padding: "24px" }) },
          { ...inner, rect: rect(24, 24, 84, 24) },
        ],
      ),
    ).toEqual([["box", "padding", "resize"]])
  })
  test("four items moved inside one container are one new layout", () => {
    const items = [0, 1, 2, 3].map((i) =>
      snap(`li${i}`, {
        tag: "li",
        parentKey: "main:0>ul:0",
        text: `${i}`,
        rect: rect(i * 50, 0, 40),
      }),
    )
    const moved = items.map((item) => ({ ...item, rect: rect(item.rect.x + 300, 0, 40) }))
    const result = diffFrames(frame(...items), frame(...moved))
    expect(result).toHaveLength(1)
    const [action] = result[0]!.actions
    expect(action).toMatchObject({ kind: "reflow" })
    expect(action?.kind === "reflow" && action.items).toHaveLength(4)
    // Three stay separate moves, as before.
    expect(kinds(items.slice(0, 3), moved.slice(0, 3))).toEqual([
      ["li0", "move"],
      ["li1", "move"],
      ["li2", "move"],
    ])
  })
  test("coming and going, but not scrolling, remounting or animating", () => {
    const fresh = snap("fresh", { tag: "p", text: "New", parentKey: "main:0" })
    expect(kinds([box], [box, fresh])).toEqual([["fresh", "appear"]])
    expect(kinds([box, fresh], [box])).toEqual([["fresh", "leave"]])
    expect(kinds([box], [box, fresh], [{ outside: new Set(["fresh"]) }])).toEqual([])
    expect(kinds([box, fresh], [box], [{}, { outside: new Set(["fresh"]) }])).toEqual([])
    // Two look-alikes remounted elsewhere cannot be told apart, so nothing came or went.
    const pair = (ids: string[], x: number) =>
      ids.map((uid, i) => ({ ...fresh, uid, rect: rect(x + i * 120, 0) }))
    expect(kinds([box, ...pair(["a", "b"], 0)], [box, ...pair(["c", "d"], 300)])).toEqual([])
    expect(kinds([box, fresh], [box], [{}, { animating: new Set(["fresh"]) }])).toEqual([
      ["fresh", "standback"],
    ])
  })
  test("a box that begins or ends to paint was there before", () => {
    const box = snap("a", { tag: "div", styles: stylesOf({ backgroundColor: "rgb(1, 2, 3)" }) })
    const without = Object.assign(frame(), { plain: new Set(["a"]) })
    const [painted, ...more] = diffFrames(without, frame(box))
    expect(more).toEqual([])
    const clear = "rgba(0, 0, 0, 0)"
    const fill = { kind: "style", uid: "a", property: "backgroundColor" }
    expect(painted!.actions).toContainEqual({ ...fill, from: clear, to: "rgb(1, 2, 3)" })
    const [cleared] = diffFrames(frame(box), without)
    expect(cleared!.actions).toContainEqual({ ...fill, from: "rgb(1, 2, 3)", to: clear })
    // Its first words are new.
    const [worded] = diffFrames(without, frame({ ...box, text: "Hello" }))
    expect(worded!.actions[0]!.kind).toBe("appear")
  })
  test("a list that is made anew and moves is no new list", () => {
    const list = (ids: string[], y: number) =>
      ids.map((uid, slot) => snap(uid, { tag: "li", slot, rect: rect(slot * 40, y, 32, 32) }))
    const all = kinds(list(["a", "b", "c"], 0), list(["d", "e", "f"], 20)).map(([, kind]) => kind)
    expect(all).not.toContain("appear")
    expect(all).not.toContain("leave")
    const more = kinds(list(["a", "b"], 0), list(["d", "e", "f"], 20)).map(([, kind]) => kind)
    expect(more).toContain("appear")
  })
  test("words that only a screen reader sees do not come or go", () => {
    const hidden = snap("s", { tag: "span", text: "Settings", rect: rect(9, 9, 1, 1) })
    expect(kinds([box], [box, hidden])).toEqual([])
    const line = snap("hr", { tag: "hr", parentKey: "main:0", rect: rect(0, 60, 800, 1) })
    expect(kinds([box], [box, line])).toEqual([["hr", "appear"]])
    expect(kinds([box, line], [box])).toEqual([["hr", "leave"]])
  })
  test("only the outermost of nested new elements is reported", () => {
    const card = snap("card", { tag: "section", parentKey: "main:0", rect: rect(0, 100, 400, 200) })
    const title = snap("title", { tag: "h2", ancestor: "card", text: "Hi", rect: rect(0, 100) })
    expect(kinds([box], [box, card, title])).toEqual([["card", "appear"]])
  })
  test("a page color is one change on the page", () => {
    const page = (color: string) => ({
      page: snap("page", { tag: "body", styles: styles({ color }) }),
    })
    const p = snap("p", { tag: "p", text: "Hi", parentKey: "main:0" })
    const red = "rgb(255, 0, 0)"
    expect(
      kinds([p], [{ ...p, styles: styles({ color: red }) }], [page("rgb(0, 0, 0)"), page(red)]),
    ).toEqual([["page", "color"]])
  })
})

describe("what an edit pushes aside", () => {
  const panel = snap("panel", { tag: "div", parentKey: "main:0", rect: rect(0, 0, 400, 100) })
  const line = (uid: string, y: number, over: Partial<Snapshot> = {}) =>
    snap(uid, { tag: "p", parentKey: "main:0>div:0", ancestor: "panel", rect: rect(0, y), ...over })

  test("everything that moved or changed size is listed, with the box it stands in", () => {
    const before = frame(
      panel,
      line("a", 0, { text: "First", slot: 0 }),
      line("b", 40, { slot: 1 }),
    )
    const after = frame(
      { ...panel, rect: rect(0, 0, 400, 140) },
      line("a", 0, { text: "First", slot: 0 }),
      line("new", 40, { text: "New", slot: 1 }),
      line("b", 80, { slot: 2 }),
    )
    expect(diffFrames(before, after).shifts).toEqual([
      { uid: "panel", ancestor: undefined, dx: 0, dy: 0, dw: 0, dh: 40, box: true },
      { uid: "b", ancestor: "panel", dx: 0, dy: 40, dw: 0, dh: 0, box: true },
    ])
  })

  test("a box without paint is not one whose size can be seen", () => {
    const clear = styles({ backgroundColor: "rgba(0, 0, 0, 0)" })
    const before = frame({ ...panel, styles: clear })
    const after = frame({ ...panel, styles: clear, rect: rect(0, 0, 400, 140) })
    expect(diffFrames(before, after).shifts?.map((shift) => shift.box)).toEqual([false])
  })

  test("what went with a removed element is kept for drawing it", () => {
    const [change] = diffFrames(frame(panel, line("a", 0, { text: "First" })), frame())
    const leave = change!.actions.find((action) => action.kind === "leave")
    expect(change!.uid).toBe("panel")
    expect(leave?.kind === "leave" && leave.inside.map((item) => item.uid)).toEqual(["a"])
  })
})

test("a wider text explains only moves that are no longer than what it gained", () => {
  const button = snap("button", { text: "Start", rect: { x: 0, y: 0, width: 100, height: 40 } })
  const beside = snap("beside", { text: "Docs", rect: { x: 120, y: 0, width: 80, height: 40 } })
  const panel = snap("panel", {
    parentKey: "elsewhere",
    rect: { x: 300, y: 200, width: 200, height: 100 },
  })
  const kinds = diffFrames(
    frame(button, beside, panel),
    frame(
      { ...button, text: "Start now", rect: { ...button.rect, width: 130 } },
      { ...beside, rect: { ...beside.rect, x: 150 } },
      { ...panel, rect: { ...panel.rect, x: 610 } },
    ),
  ).map((change) => [change.uid, ...change.actions.map(({ kind }) => kind)])
  expect(kinds).toEqual([
    ["button", "text"],
    ["panel", "move"],
  ])
})

test("a neighbor that a wider margin pushed aside was not moved by itself", () => {
  const button = snap("button", {
    text: "Start",
    styles: stylesOf({ padding: "0px 16px", margin: "0px 8px 0px 0px" }),
  })
  const beside = snap("beside", { text: "Docs", rect: rect(108, 0, 80) })
  const changes = diffFrames(
    frame(button, beside),
    frame(
      {
        ...button,
        rect: rect(0, 0, 116),
        styles: stylesOf({ padding: "0px 24px", margin: "0px 32px 0px 0px" }),
      },
      { ...beside, rect: rect(148, 0, 80) },
    ),
  )
  expect(changes.map(({ uid }) => uid)).toEqual(["button"])
})
