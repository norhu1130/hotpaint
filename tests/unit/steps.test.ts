import { describe, expect, test } from "vitest"
import { noteOf } from "../../src/overlay/describe"
import { Passed, withSteps } from "../../src/runtime/steps"
import type { Snapshot, TargetChange } from "../../src/runtime/types"
import { snap, stylesOf } from "./frames"

const padded = (padding: string, color = "red") =>
  snap("a", { text: "Buy", styles: stylesOf({ padding, color }) })
const change = (before: Snapshot, after: Snapshot): TargetChange => ({
  uid: "a",
  before,
  after,
  actions: [
    {
      kind: "style",
      uid: "a",
      property: "padding",
      from: before.styles.padding,
      to: after.styles.padding,
    },
  ],
})

describe("looks between the first and the last", () => {
  test("only what the change is about makes a step", () => {
    const looks = [padded("8px"), padded("8px", "blue"), padded("16px"), padded("24px")]
    const { via } = withSteps(change(padded("8px"), padded("24px")), looks)
    expect(via!.map((look) => look.styles.padding)).toEqual(["16px"])
  })

  test("a change with nothing in between has no steps", () => {
    const whole = change(padded("8px"), padded("24px"))
    expect(withSteps(whole, [padded("8px"), padded("24px")])).toEqual(whole)
  })

  test("the tag names every value on the way", () => {
    const steps = withSteps(change(padded("8px"), padded("24px")), [padded("16px")])
    expect(noteOf(steps, "spacing")).toEqual(["padding 8px → 16px → 24px"])
  })

  test("looks are noted once and handed out once", () => {
    const passed = new Passed()
    passed.note([padded("8px")])
    passed.note([padded("8px")])
    passed.note([padded("16px")])
    expect(passed.take().get("a")).toHaveLength(2)
    expect(passed.take().size).toBe(0)
  })
})
