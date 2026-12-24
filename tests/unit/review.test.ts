// @vitest-environment node
import { describe, expect, it } from "vitest"
import { align, type Branch } from "../../src/review/align"
import { compare, describe as inWords, stepsOf, type Reading } from "../../src/review/compare"
import { animate } from "../../src/review/webp"
import { STYLE_NAMES, type Snapshot, type StyleName } from "../../src/runtime/types"

type Node = {
  tag: string
  text?: string
  id?: string
  y?: number
  style?: Partial<Record<StyleName, string>>
  inside?: Node[]
}

/** One load of a page. Every load numbers its elements anew, as a browser would. */
function load(nodes: Node[], first = 1): Reading {
  let count = first
  const elements: Snapshot[] = []
  const styles = (own: Node["style"] = {}) =>
    Object.fromEntries(STYLE_NAMES.map((name) => [name, own[name] ?? ""])) as Snapshot["styles"]
  const visit = (node: Node, slot: number, parentKey: string, ancestor?: string): Branch => {
    const uid = `n${count++}`
    const { tag, text = "", id = "", inside = [] } = node
    const rect = { x: 0, y: node.y ?? elements.length * 40, width: 300, height: 30 }
    elements.push({
      uid,
      tag,
      text,
      domId: id || undefined,
      parentKey,
      ancestor,
      neighbors: "|",
      slot,
      rect,
      scroll: { x: 0, y: 0 },
      pinned: false,
      styles: styles(node.style),
      interaction: "",
      visible: true,
      revision: 0,
    })
    const key = `${parentKey}>${tag}:${slot}`
    const children = inside.map((child, i) => visit(child, i, key, uid))
    return { uid, tag, id, classes: "", text, inside: children }
  }
  const inside = nodes.map((node, i) => visit(node, i, ""))
  const page = { ...elements[0]!, uid: "page", tag: "body", text: "", styles: styles() }
  return {
    elements,
    page,
    outside: [],
    animating: [],
    outline: { uid: "n0", tag: "body", id: "", classes: "", text: "", inside },
  }
}

const twice = (nodes: Node[], first: number): [Reading, Reading] => [
  load(nodes, first),
  load(nodes, first + 500),
]
const changesOf = (before: Node[], after: Node[]) =>
  compare(twice(before, 1), twice(after, 100)).changes.map(inWords)

const card = (title: string, padding = "8px"): Node => ({
  tag: "article",
  style: { padding },
  inside: [
    { tag: "h3", text: title },
    { tag: "button", text: "Buy" },
  ],
})

describe("align", () => {
  it("pairs like boxes in order, although nothing tells them apart but their contents", () => {
    const before = load([card("One"), card("Two"), card("Three")])
    const after = load([card("New"), card("One"), card("Two"), card("Three")], 50)
    const pairs = align(before.outline, after.outline)
    const buttons = ({ elements }: Reading) => elements.filter(({ tag }) => tag === "button")
    const news = buttons(after)
    expect(buttons(before).map(({ uid }) => pairs.get(uid))).toEqual(
      news.slice(1).map(({ uid }) => uid),
    )
  })

  it("finds an element that moved into another container by its words", () => {
    const before = load([{ tag: "nav", inside: [{ tag: "a", text: "Sign in" }] }, { tag: "main" }])
    const after = load(
      [{ tag: "nav" }, { tag: "main", inside: [{ tag: "a", text: "Sign in" }] }],
      9,
    )
    const link = ({ elements }: Reading) => elements.find(({ tag }) => tag === "a")!.uid
    expect(align(before.outline, after.outline).get(link(before))).toBe(link(after))
  })
})

describe("compare", () => {
  it("finds nothing between two loads of the same page", () => {
    const page = [card("One"), card("Two"), { tag: "p", text: "" }]
    expect(changesOf(page, page)).toEqual([])
  })

  it("tells new words, a new style, and what came and went", () => {
    expect(
      changesOf(
        [{ tag: "h1", text: "Old" }, card("One"), { tag: "p", text: "Gone soon", y: 400 }],
        [{ tag: "h1", text: "New" }, card("One", "24px"), card("Two")],
      ).sort(),
    ).toEqual([
      "<article>: added",
      "<article>: padding 8px → 24px",
      "<p> “Gone soon”: removed",
      "“Old” → “New”",
    ])
  })

  it("leaves out what differs between two loads of the same version", () => {
    const page = (title: string, time: string) => [
      { tag: "h1", text: title },
      { tag: "p", text: time },
    ]
    const { changes, restless } = compare(
      [load(page("Old", "9:41")), load(page("Old", "9:42"), 20)],
      [load(page("New", "9:43"), 40), load(page("New", "9:44"), 60)],
    )
    expect(changes.map(inWords)).toEqual(["“Old” → “New”"])
    expect(restless).toBe(1)
  })

  it("plays the same change of neighbors in one step, and words one by one", () => {
    const titles = ["One", "Two", "Three"]
    const { changes } = compare(
      twice([{ tag: "h1", text: "Old" }, ...titles.map((title) => card(title))], 1),
      twice([{ tag: "h1", text: "New" }, ...titles.map((title) => card(title, "24px"))], 100),
    )
    expect(stepsOf(changes, 800).map(({ words }) => words)).toEqual([
      "“Old” → “New”",
      "<article>: padding 8px → 24px (and 2 more)",
    ])
  })
})

describe("animate", () => {
  const still = (byte: number, size: number) => {
    const data = Buffer.alloc(size, byte)
    const head = Buffer.alloc(20)
    head.write("RIFF", 0)
    head.writeUInt32LE(12 + size + (size % 2), 4)
    head.write("WEBPVP8 ", 8)
    head.writeUInt32LE(size, 16)
    return Buffer.concat([head, data, Buffer.alloc(size % 2)])
  }

  it("writes a file whose sizes add up, also for pictures of an odd length", () => {
    const file = animate(
      [
        { data: still(1, 7), x: 0, y: 0, width: 100, height: 50, ms: 40 },
        { data: still(2, 10), x: 20, y: 6, width: 3, height: 5, ms: 2000.4 },
      ],
      100,
      50,
    )
    expect(file.readUInt32LE(4)).toBe(file.length - 8)
    const frames = []
    for (let at = 12; at < file.length;) {
      const size = file.readUInt32LE(at + 4)
      if (file.toString("latin1", at, at + 4) === "ANMF") {
        const u24 = (offset: number) => file.readUIntLE(at + 8 + offset, 3)
        frames.push([u24(0) * 2, u24(3) * 2, u24(6) + 1, u24(9) + 1, u24(12)])
      }
      at += 8 + size + (size % 2)
    }
    expect(frames).toEqual([
      [0, 0, 100, 50, 40],
      [20, 6, 3, 5, 2000],
    ])
  })

  it("refuses anything else than a WebP", () => {
    const data = Buffer.from("not a picture at all")
    expect(() => animate([{ data, x: 0, y: 0, width: 1, height: 1, ms: 1 }], 1, 1)).toThrow()
  })
})
