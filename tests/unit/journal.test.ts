import { expect, test, vi } from "vitest"
import type { ServerMessage } from "../../src/shared/protocol"
import { Journal } from "../../src/server/journal"

const change = (at: number) => ({
  file: "app/page.tsx",
  at,
  kind: "markup" as const,
  removed: [],
  added: [`words ${at}`],
})

test("a page that comes back after hours is told of everything an agent did meanwhile", () => {
  const journal = new Journal("token", "salt", () => {})
  const minute = 60_000
  // An edit every two minutes for five hours.
  for (let i = 0; i < 150; i++) journal.publish(change(i * 2 * minute))
  expect(journal.since(0)).toHaveLength(150)
  journal.dispose()
})

test("a hook that comes after the decision corrects it, and only for the time it names", () => {
  vi.useFakeTimers({ now: 100_000 })
  const sent: ServerMessage[] = []
  const journal = new Journal("token", "salt", (message) => sent.push(message))
  journal.publish(change(90_000))
  journal.publish(change(100_000))
  vi.advanceTimersByTime(700)
  expect(sent.slice(-2)).toEqual([
    { type: "owner", seq: 1, owner: "user" },
    { type: "owner", seq: 2, owner: "user" },
  ])
  vi.advanceTimersByTime(3000)
  const hook = { v: 2, run: "r", session: "s", op: "o", agent: "claude", tool: "Bash" } as const
  journal.receive({ ...hook, phase: "complete", at: 100_100, spanMs: 1000 })
  expect(sent.slice(4)).toEqual([{ type: "owner", seq: 2, owner: "claude" }])
  expect(journal.since(0).map(({ owner }) => owner)).toEqual(["user", "claude"])
  journal.dispose()
  vi.useRealTimers()
})
