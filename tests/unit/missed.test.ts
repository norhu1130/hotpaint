import { describe, expect, test } from "vitest"
import { Missed, rebase, type MissedEdit } from "../../src/runtime/missed"
import type { Snapshot, TargetChange } from "../../src/runtime/types"
import { rect, snap } from "./frames"

const text = (before: Snapshot, after: Snapshot): TargetChange => ({
  uid: after.uid,
  before,
  after,
  actions: [{ kind: "text", uid: after.uid, before: before.text, after: after.text }],
})
const a = snap("a", { text: "One" })
const b = snap("a", { text: "Two" })
const c = snap("a", { text: "Three" })
const came = (item: Snapshot): TargetChange => ({
  uid: item.uid,
  before: item,
  after: item,
  actions: [{ kind: "appear", uid: item.uid }],
})
const went = (item: Snapshot): TargetChange => ({
  uid: item.uid,
  before: item,
  after: item,
  actions: [{ kind: "leave", uid: item.uid, rect: item.rect, inside: [] }],
})

/** The rest of an entry, for tests that are about the change. */
const about = (change: TargetChange, over: Partial<MissedEdit> = {}): MissedEdit => ({
  change,
  label: "claude",
  page: "/",
  certain: true,
  ...over,
})

describe("edits nobody saw", () => {
  test("several edits of one place are one, with the looks in between", () => {
    const missed = new Missed()
    missed.add(about(text(a, b)))
    missed.add(about(text(b, c)))
    missed.add(about(text(c, snap("a", { text: "Four" }))))
    expect(missed.count("/").certain).toBe(1)
    const { change } = missed.take("/")!
    expect(change.actions).toEqual([{ kind: "text", uid: "a", before: "One", after: "Four" }])
    expect(change.via!.map((look) => look.text)).toEqual(["Two", "Three"])
  })

  test("only the newest looks in between are kept, also through a reload and a replay", () => {
    const missed = new Missed()
    const items = ["1", "2", "3", "4", "5", "6"].map((name) => snap("a", { text: name }))
    items.slice(1).forEach((item, i) => missed.add(about(text(items[i]!, item))))
    const after = new Missed()
    after.restore(JSON.parse(JSON.stringify(missed.save())))
    const { change } = rebase(after.take("/")!.change, items.at(-1)!)
    expect(change.via!.map((look) => look.text)).toEqual(["3", "4", "5"])
  })

  test("a place that is only pointed out later keeps the look it started from", () => {
    const missed = new Missed()
    missed.add(about(text(a, b)))
    missed.add(about(came(c), { still: true }))
    const { change, still } = missed.take("/")!
    expect(still).toBeUndefined()
    expect(change.actions).toEqual([{ kind: "text", uid: "a", before: "One", after: "Three" }])
  })

  test("an edit that was taken back is not worth a look", () => {
    const missed = new Missed()
    missed.add(about(text(a, b)))
    missed.add(about(text(b, a)))
    expect(missed.count("/")).toEqual({ certain: 0, unsure: 0 })
  })

  test("an edit that was seen is not added, but updates one that waits", () => {
    const missed = new Missed()
    missed.update(text(a, b))
    expect(missed.count("/")).toEqual({ certain: 0, unsure: 0 })
    missed.add(about(text(a, b)))
    missed.update(text(b, c))
    expect(missed.take("/")!.change.after.text).toBe("Three")
  })

  test("a remounted element is still the same place", () => {
    const missed = new Missed()
    missed.add(about(text(a, b)))
    missed.add(about(text(b, { ...c, uid: "z" })))
    expect(missed.count("/").certain).toBe(1)
    expect(missed.take("/")!.change.uid).toBe("z")
  })

  test("what came stays new when it is edited, and is nothing when it went again", () => {
    const missed = new Missed()
    missed.add(about(came(a)))
    missed.add(about(text(a, b)))
    expect(missed.count("/").certain).toBe(1)
    missed.add(about(went(b)))
    expect(missed.count("/")).toEqual({ certain: 0, unsure: 0 })
  })
})

describe("what is known about a missed edit", () => {
  test("each page has its own, and what was surely missed comes first", () => {
    const missed = new Missed()
    missed.add(about(text(a, b), { certain: false }))
    missed.add(about(came(snap("x")), { label: "codex" }))
    missed.add(about(came(snap("y")), { page: "/other" }))
    expect(missed.count("/")).toEqual({ certain: 1, unsure: 1 })
    expect(missed.take("/")!.label).toBe("codex")
    expect(missed.take("/")!.certain).toBe(false)
    expect(missed.take("/")).toBeUndefined()
    expect(missed.count("/other").certain).toBe(1)
  })

  test("the last agent is named, and one sure miss is enough", () => {
    const missed = new Missed()
    missed.add(about(text(a, b)))
    missed.add(about(text(b, c), { label: "codex", certain: false }))
    expect(missed.take("/")).toMatchObject({ label: "codex", certain: true })
  })

  test("after a reload an edit is tied to the element that stands for it", () => {
    const before = new Missed()
    before.add(about(text(a, b)))
    const after = new Missed()
    after.restore(JSON.parse(JSON.stringify(before.save())))
    // The same uid now belongs to something else.
    after.update(text(snap("a", { text: "Other" }), snap("a", { text: "Thing" })))
    after.relink("/", (known) => (known.text === "Two" ? "q" : undefined))
    after.update(text({ ...b, uid: "q" }, { ...c, uid: "q" }))
    expect(after.take("/")!.change).toMatchObject({
      uid: "q",
      actions: [{ kind: "text", before: "One", after: "Three" }],
    })
  })
})

describe("replaying at the place where the element stands now", () => {
  test("the old and the new place move along with the element", () => {
    const from = rect(0, 0)
    const to = rect(50, 0)
    const change: TargetChange = {
      uid: "a",
      before: { ...a, rect: from },
      after: { ...a, rect: to },
      actions: [{ kind: "move", uid: "a", from, to }],
    }
    const { change: now, still } = rebase(change, { ...a, uid: "z", rect: rect(50, 30) })
    expect(still).toBe(false)
    expect(now.uid).toBe("z")
    expect(now.before.rect).toEqual(rect(0, 30))
    expect(now.actions).toEqual([{ kind: "move", uid: "z", from: rect(0, 30), to: rect(50, 30) }])
  })

  test("an element that changed again since is only pointed out", () => {
    expect(rebase(text(a, b), b).still).toBe(false)
    expect(rebase(text(a, b), c).still).toBe(true)
  })
})
