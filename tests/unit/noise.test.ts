import { expect, test } from "vitest"
import { Restless } from "../../src/runtime/noise"
import type { TargetChange, VisualAction } from "../../src/runtime/types"
import { snap } from "./frames"

const change = (uid: string, action: Partial<VisualAction> & { kind: string }): TargetChange => {
  const item = snap(uid, { parentKey: "main:0>ul:0" })
  return { uid, before: item, after: item, actions: [{ uid, ...action } as VisualAction] }
}
const recolor = (uid: string) => change(uid, { kind: "style", property: "color" })
const noisy = (restless: Restless, item: TargetChange, now: number, patient = true) =>
  restless.noisy([item], now, patient).has(item.uid)

test("any kind of change that keeps coming is a rhythm of the page", () => {
  for (const item of [
    recolor("a"),
    change("a", { kind: "style", property: "source" }),
    change("a", { kind: "move" }),
    change("a", { kind: "resize" }),
    change("a", { kind: "text" }),
  ]) {
    const restless = new Restless()
    for (const at of [0, 1000, 2000]) restless.record([item], at)
    expect(noisy(restless, item, 2000, false)).toBe(false)
    restless.record([item], 3000)
    expect(noisy(restless, item, 3000, false)).toBe(true)
  }
})

test("a slow rhythm counts only when unowned changes cannot be edits", () => {
  const restless = new Restless()
  const item = recolor("a")
  for (const at of [0, 15_000, 30_000]) restless.record([item], at)
  expect(noisy(restless, item, 30_000)).toBe(true)
  expect(noisy(restless, item, 30_000, false)).toBe(false)
  // It rests, and is trusted again.
  expect(noisy(restless, item, 75_000)).toBe(false)
})

test("elements that come and go count against their container", () => {
  const restless = new Restless()
  // Every one is a new node with a new uid.
  for (const [i, at] of [0, 700, 1400, 2100].entries())
    restless.record([change(`n${i}`, { kind: i % 2 ? "leave" : "appear" })], at)
  expect(noisy(restless, change("n9", { kind: "appear" }), 2100, false)).toBe(true)
  // A style change of a sibling is a different matter.
  expect(noisy(restless, recolor("other"), 2100, false)).toBe(false)
})

test("an owned edit is forgotten, and one place does not taint another", () => {
  const restless = new Restless()
  const item = recolor("a")
  for (const at of [0, 100, 200, 300]) restless.record([item], at)
  expect(noisy(restless, recolor("b"), 300)).toBe(false)
  restless.forget(item)
  expect(noisy(restless, item, 300)).toBe(false)
})

test("what follows an edit starts no rhythm, and a rhythm goes on during an edit", () => {
  const restless = new Restless()
  const pushed = change("svg", { kind: "move" })
  for (let i = 0; i < 5; i++) restless.record([pushed], i * 3000, true)
  expect(noisy(restless, pushed, 15_000)).toBe(false)
  const ticker = change("clock", { kind: "text" })
  restless.record([ticker], 20_000)
  for (let i = 1; i < 4; i++) restless.record([ticker], 20_000 + i * 1000, true)
  expect(noisy(restless, ticker, 24_000)).toBe(true)
})
