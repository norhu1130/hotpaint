import { expect, test } from "vitest"
import { diffFrames } from "../../src/runtime/diff"
import { authorsOf, choose, Edits } from "../../src/runtime/edits"
import { fingerprint, type Notice } from "../../src/shared/protocol"
import { frame, snap } from "./frames"

const SALT = "salt"
const mark = (...tokens: string[]) => tokens.map((token) => fingerprint(SALT, token))
const notice = (over: Partial<Notice> = {}): Notice => ({
  seq: 1,
  at: 0,
  owner: "claude",
  kind: "markup",
  removed: [],
  added: [],
  ...over,
})
const open = (...notices: Notice[]) => {
  const edits = new Edits()
  for (const item of notices) edits.add(item, 0)
  return edits.open
}
const none = new Map<string, Set<string>>()
const nothing = new Set<string>()
const miss = () => false

/** A heading gets new text and grows, and pushes two paragraphs down. */
const heading = snap("h", { text: "Old words" })
const below = [
  snap("p1", { rect: { x: 0, y: 100, width: 200, height: 20 } }),
  snap("p2", { rect: { x: 0, y: 140, width: 200, height: 20 } }),
]
const pushed = below.map((item) => ({ ...item, rect: { ...item.rect, y: item.rect.y + 30 } }))
const changes = diffFrames(
  frame(heading, ...below),
  frame(
    { ...heading, text: "New words", rect: { ...heading.rect, height: heading.rect.height + 30 } },
    ...pushed,
  ),
)

test("the cause is shown and what it pushed around is not", () => {
  const edits = open(notice({ removed: mark("t:Old words"), added: mark("t:New words") }))
  const choice = choose(changes, edits, SALT, none, miss, nothing)!
  expect(choice.level).toBe("explained")
  expect(choice.changes.map((change) => change.uid)).toEqual(["h"])
})

test("a rewritten element is a cause even when no word of the source matches it", () => {
  // The source changed a number in a style object. The page shows a rewritten attribute.
  const moved = diffFrames(frame(...below), frame(below[0]!, pushed[1]!))
  const evidence = new Map([["p2", new Set<string>()]])
  const choice = choose(moved, open(notice()), SALT, evidence, miss, nothing)!
  expect(choice.level).toBe("direct")
  expect(choice.changes.map((change) => change.uid)).toEqual(["p2"])
})

test("class names and style rules explain a change as well as text does", () => {
  const moved = diffFrames(frame(...below), frame(...pushed))
  const byClass = choose(
    moved,
    open(notice({ removed: mark("w:mt-3"), added: mark("w:mt-8") })),
    SALT,
    new Map([["p1", new Set(mark("w:mt-8"))]]),
    miss,
    nothing,
  )!
  expect([byClass.level, byClass.changes.map((change) => change.uid)]).toEqual([
    "explained",
    ["p1"],
  ])
  const byRule = choose(
    moved,
    open(notice({ kind: "style" })),
    SALT,
    none,
    (uid) => uid === "p2",
    nothing,
  )!
  expect([byRule.level, byRule.changes.map((change) => change.uid)]).toEqual(["explained", ["p2"]])
})

test("with nothing to go by, what looks different is shown once and never as a second cue", () => {
  const moved = diffFrames(frame(...below), frame(...pushed))
  const edits = open(notice())
  const first = choose(moved, edits, SALT, none, miss, nothing)!
  expect([first.level, first.total]).toEqual(["visual", 2])
  for (const edit of edits) edit.shown = "explained"
  expect(choose(moved, edits, SALT, none, miss, nothing)).toBeNull()
})

test("a newer edit that has shown nothing still gets its one guess", () => {
  const edits = open(notice({ seq: 1 }), notice({ seq: 2 }))
  edits[0]!.shown = "direct"
  const moved = diffFrames(frame(...below), frame(...pushed))
  expect(choose(moved, edits, SALT, none, miss, nothing)?.level).toBe("visual")
  edits[1]!.shown = "visual"
  expect(choose(moved, edits, SALT, none, miss, nothing)).toBeNull()
})

test("what the page keeps changing by itself needs the source to say the same", () => {
  const noisy = new Set(["h"])
  const blind = choose(changes, open(notice()), SALT, none, miss, noisy)
  expect(blind?.changes.map((c) => c.uid) ?? []).not.toContain("h")
  const edits = open(notice({ added: mark("t:New words") }))
  expect(choose(changes, edits, SALT, none, miss, noisy)?.changes.map((c) => c.uid)).toEqual(["h"])
})

test("no more than six places, the best explained first", () => {
  const many = Array.from({ length: 9 }, (_, i) => snap(`n${i}`, { text: `t${i}` }))
  const after = many.map((item, i) => ({ ...item, text: `u${i}` }))
  const edits = open(notice({ added: mark("t:u8") }))
  const choice = choose(
    diffFrames(frame(...many), frame(...after)),
    edits,
    SALT,
    none,
    miss,
    nothing,
  )!
  expect(choice.changes).toHaveLength(6)
  expect(choice.total).toBe(9)
  expect(choice.changes[0]!.uid).toBe("n8")
})

test("edits wait for their owner and leave when their time is up", () => {
  const edits = new Edits()
  edits.add(notice({ owner: null }), 1000)
  expect(edits.open[0]!.owner).toBeNull()
  edits.setOwner(1, "user")
  expect(edits.open[0]!.owner).toBe("user")
  expect(edits.expire(4000)).toHaveLength(0)
  expect(edits.expire(4600).map((edit) => edit.seq)).toEqual([1])
  expect(edits.open).toHaveLength(0)
})

test("with several agents at once, one whose edit is seen elsewhere is not named for the rest", () => {
  const card = snap("card", { rect: { x: 0, y: 200, width: 200, height: 20 } })
  const moved = { ...card, rect: { ...card.rect, x: 300 } }
  const both = diffFrames(frame(heading, card), frame({ ...heading, text: "New words" }, moved))
  const edits = open(
    notice({ seq: 1, owner: "codex", added: mark("w:right") }),
    notice({ seq: 2, owner: "claude", added: mark("t:New words") }),
  )
  const evidence = new Map([["card", new Set<string>()]])
  const author = authorsOf(both, edits, SALT, evidence)
  expect(both.map((change) => [change.uid, author(change)])).toEqual([
    ["h", "claude"],
    ["card", "codex"],
  ])
  // Alone, an agent is named for all that its edit did.
  const alone = authorsOf(both, edits.slice(1), SALT, evidence)
  expect(both.map(alone)).toEqual(["claude", "claude"])
})
