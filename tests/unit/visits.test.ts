import { describe, expect, test } from "vitest"
import { classFinder, runsOf, sinceVisit, type Visit } from "../../src/runtime/visits"
import { fingerprint } from "../../src/shared/protocol"
import { tokensOf } from "../../src/server/tokens"
import { frame, snap, stylesOf } from "./frames"

const element = (value: string) => ({ getAttribute: () => value }) as unknown as Element
/** What the bridge says about a file that got this text. */
const added = (source: string) =>
  new Set([...tokensOf(source).keys()].map((token) => fingerprint("salt", token)))
const visit = (over: Partial<Visit> = {}): Visit => ({
  at: 0,
  texts: new Set(),
  classes: new Set(),
  rules: null,
  looks: frame(),
  ...over,
})

describe("class names that an edit brought to another page", () => {
  const button = element("rounded bg-blue-600 px-5 py-3 text-white")
  const row = element("flex gap-2")

  test("a page that was not open needs several names in a row", () => {
    const find = classFinder([button, row], "salt", undefined)
    expect(find(added('cn("bg-blue-600 px-5 py-3 text-white", x)'))).toEqual([button])
    expect(find(added('className="flex gap-2"'))).toEqual([])
  })

  test("on a page that was open one new name will do, and old ones never", () => {
    const known = visit({ classes: new Set(["flex gap-2"]) })
    const find = classFinder([button, row], "salt", known)
    expect(find(added('active ? "bg-blue-600" : "gap-2"'))).toEqual([button])
  })

  test("runs have four names or more", () => {
    expect(runsOf(["a", "b", "c"])).toEqual([])
    expect(runsOf(["a", "b", "c", "d", "e"])).toEqual(["a b c d", "a b c d e", "b c d e"])
  })
})

describe("the look of an element when its page was left", () => {
  const red = snap("old", { text: "Buy", styles: stylesOf({ color: "red" }) })
  const blue = snap("new", { text: "Buy", styles: stylesOf({ color: "blue" }) })

  test("is what a replay starts from", () => {
    const change = sinceVisit(blue, visit({ looks: frame(red) }))!
    expect(change).toMatchObject({ uid: "new", before: { uid: "new" } })
    expect(change.actions).toEqual([
      { kind: "style", uid: "new", property: "color", from: "red", to: "blue" },
    ])
  })

  test("is found when something was put in front of the page in body", () => {
    const moved = { ...blue, parentKey: "main:7>div:0" }
    expect(sinceVisit(moved, visit({ looks: frame(red) }))?.actions).toHaveLength(1)
    const other = { ...blue, parentKey: "main:0>div:3" }
    expect(sinceVisit(other, visit({ looks: frame(red) }))).toBeUndefined()
  })

  test("does not depend on a pointer over the page, only on one over the element", () => {
    const left = (interaction: string) => visit({ looks: frame({ ...red, interaction }) })
    const now = { ...blue, interaction: "000000" }
    expect(sinceVisit(now, left("000100"))?.actions).toHaveLength(1)
    expect(sinceVisit(now, left("100100"))).toBeUndefined()
  })

  test("is unknown for one that was not measured or has a double", () => {
    expect(sinceVisit(blue, visit())).toBeUndefined()
    const twins = frame(red, { ...red, uid: "twin" })
    expect(sinceVisit(blue, visit({ looks: twins }))).toBeUndefined()
  })
})
