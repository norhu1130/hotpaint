import { expect, test } from "vitest"
import { replacedBy } from "../../src/runtime/ledger"
import type { Notice } from "../../src/shared/protocol"

const notice = (seq: number, removed: string[], added: string[]): Notice => ({
  seq,
  at: seq,
  owner: "claude",
  kind: "markup",
  removed,
  added,
})

test("an edit is replaced when later ones took back all that it wrote, and not a part", () => {
  const first = notice(1, [], ["A new heading", "px-4"])
  const other = notice(2, ["px-4"], ["px-6"])
  const last = notice(3, ["A new heading"], ["Another heading"])
  expect(replacedBy([first, other])(first)).toBe(false)
  expect(replacedBy([first, other, last])(first)).toBe(true)
  expect(replacedBy([first, other, last])(last)).toBe(false)
  // What was there before does not count, and an edit without words cannot be told.
  expect(replacedBy([notice(1, ["px-6"], []), other])(other)).toBe(false)
  expect(replacedBy([notice(4, [], [])])(notice(1, [], []))).toBe(false)
})
