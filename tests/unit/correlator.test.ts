import { beforeEach, expect, test } from "vitest"
import { Correlator } from "../../src/runtime/correlator"
import { diffFrames } from "../../src/runtime/diff"
import type { EventV1 } from "../../src/shared/protocol"
import { frame, snap } from "./frames"

const event = (op: string, phase: EventV1["phase"], over: Partial<EventV1> = {}): EventV1 => ({
  v: 1,
  run: "r",
  session: "s",
  op,
  phase,
  agent: "claude",
  tool: "Edit",
  fileKey: "f",
  at: 0,
  ...over,
})
const edit = (...uids: string[]) =>
  uids.flatMap((uid) => {
    const before = snap(uid, { text: `${uid} before` })
    return diffFrames(frame(before), frame({ ...before, text: `${uid} after` }))
  })
const none = new Set<string>()
let correlator: Correlator
beforeEach(() => void (correlator = new Correlator()))

test("a prepared operation does not claim changes until it completes", () => {
  correlator.receive(event("1", "prepare"), 0)
  expect(correlator.attribute(edit("a"), true, none)).toBeNull()
  correlator.receive(event("1", "complete"), 50)
  expect(correlator.attribute(edit("a"), true, none)?.label).toBe("claude")
})

test("the hint picks one target out of several", () => {
  correlator.receive(event("1", "prepare", { oldTextHint: "b before" }), 0)
  correlator.receive(event("1", "complete"), 1)
  const result = correlator.attribute(edit("a", "b", "c"), true, none)
  expect(result?.label).toBe("claude")
  expect(result?.changes.map((change) => change.uid)).toEqual(["b"])
  expect(result?.rest).toHaveLength(2)
})

test("a hint that matches nothing does not excuse several targets", () => {
  correlator.receive(event("1", "complete", { oldTextHint: "gone" }), 0)
  expect(correlator.attribute(edit("a", "b"), true, none)?.label).toBeNull()
})

test("overlapping files, many targets and recent user input stay neutral", () => {
  correlator.receive(event("1", "complete"), 0)
  expect(
    correlator.attribute(edit("a", "b", "c", "d", "e", "f", "g"), true, none)?.label,
  ).toBeNull()
  expect(correlator.attribute(edit("a"), false, none)?.label).toBeNull()
  correlator.receive(event("2", "complete", { fileKey: "g" }), 0)
  expect(correlator.attribute(edit("a"), true, none)?.label).toBeNull()
})

test("tickers and noisy nodes are never claimed", () => {
  correlator.receive(event("1", "complete"), 0)
  const before = snap("t", { text: "3 left" })
  const tick = diffFrames(frame(before), frame({ ...before, text: "2 left" }))
  expect(correlator.attribute(tick, true, new Set(["t"]))).toBeNull()
  expect(correlator.attribute(tick, true, none)?.label, "a steady number is content").toBe("claude")
  expect(correlator.attribute(edit("a"), true, new Set(["a"]))).toBeNull()
})

test("duplicates and late phases of a closed operation are ignored", () => {
  const done = correlator.receive(event("1", "complete"), 0)!
  expect(correlator.receive(event("1", "complete"), 1)).toBeNull()
  correlator.close(done.op, 2)
  expect(correlator.receive(event("1", "prepare"), 3)).toBeNull()
  expect(correlator.receive(event("1", "complete"), 9000)).toBeNull()
})

test("failure is terminal and releases the operation", () => {
  correlator.receive(event("1", "prepare"), 0)
  expect(correlator.receive(event("1", "failed"), 5)?.type).toBe("failed")
  expect(correlator.operations).toHaveLength(0)
  expect(correlator.receive(event("1", "complete"), 6)).toBeNull()
})

test("an expired preparation never claims success, but survives a long permission prompt", () => {
  correlator.receive(event("1", "prepare", { oldTextHint: "a before" }), 0)
  expect(correlator.expire(3499)).toHaveLength(0)
  expect(correlator.expire(3500)).toHaveLength(1)
  expect(correlator.attribute(edit("a"), true, none)).toBeNull()
  correlator.receive(event("1", "complete"), 60_000)
  expect(correlator.attribute(edit("a", "b"), true, none)?.changes[0]?.uid).toBe("a")
})

test("pending operations are bounded", () => {
  for (let i = 0; i < 100; i++) correlator.receive(event(`${i}`, "prepare"), 0)
  expect(correlator.operations.length).toBeLessThanOrEqual(32)
})

test("a command owns what changed while it ran, and nothing older", () => {
  const during = (at: number) => (op: { from?: number }) => op.from !== undefined && op.from <= at
  // It ran from 5000 to 9000 and reports at its end.
  correlator.receive(event("1", "complete", { tool: "Bash", spanMs: 4000 }), 9000)
  expect(correlator.attribute(edit("a"), true, none, during(1000))).toBeNull()
  expect(correlator.attribute(edit("a"), true, none, during(6000))?.label).toBe("claude")
})

test("an edit tool reports at once and never reaches back", () => {
  correlator.receive(event("1", "complete"), 9000)
  expect(correlator.attribute(edit("a"), true, none, (op) => op.from !== undefined)).toBeNull()
})
