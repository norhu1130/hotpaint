import { expect, test } from "vitest"
import { parseClientMessage, parseHook, parseServerMessage } from "../../src/shared/protocol"

test("wire validation is strict", () => {
  const hook = {
    v: 2,
    run: "run",
    session: "session",
    op: "op-1",
    phase: "prepare",
    agent: "claude",
    tool: "Edit",
    at: 1,
  }
  expect(parseHook(hook)).toEqual(hook)
  expect(parseHook({ ...hook, new_string: "x" })).toBeNull()
  expect(parseHook({ ...hook, v: 1 })).toBeNull()
  expect(parseHook({ ...hook, op: "a/b" })).toBeNull()
  expect(parseHook({ ...hook, at: "now" })).toBeNull()
  expect(parseHook({ ...hook, file: "app/Hero.tsx" })).toBeNull()
  expect(parseHook({ ...hook, spanMs: 1.5 })).toBeNull()
  const notice = { seq: 3, at: 5, owner: null, kind: "markup", removed: ["a1"], added: [] }
  expect(parseServerMessage("{")).toBeNull()
  expect(parseServerMessage(JSON.stringify({ type: "change", notice }))).toEqual({
    type: "change",
    notice,
    replayed: false,
  })
  // Fingerprints only: a text with a space cannot be one.
  expect(
    parseServerMessage(
      JSON.stringify({ type: "change", notice: { ...notice, added: ["Hi there"] } }),
    ),
  ).toBeNull()
  expect(
    parseServerMessage(JSON.stringify({ type: "owner", seq: 3, owner: "claude" })),
  ).not.toBeNull()
  expect(parseServerMessage(JSON.stringify({ type: "owner", seq: 3, owner: "codex" }))).toEqual({
    type: "owner",
    seq: 3,
    owner: "codex",
  })
  expect(parseServerMessage(JSON.stringify({ type: "owner", seq: 3, owner: "<b>" }))).toBeNull()
  expect(parseClientMessage('{"type":"since"}')).toBeNull()
  expect(parseClientMessage('{"type":"since","seq":4}')).toEqual({ type: "since", seq: 4 })
})
