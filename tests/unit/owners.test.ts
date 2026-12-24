import { expect, test } from "vitest"
import { fileAlias } from "../../src/server/alias"
import { Owners } from "../../src/server/owners"

test("a tool owns what changes while it runs", () => {
  const hook = (op: string, phase: "prepare" | "complete", at: number, over = {}) =>
    ({
      v: 2,
      run: "r",
      session: "s",
      op,
      phase,
      agent: "claude",
      tool: "Edit",
      at,
      ...over,
    }) as const
  const written = (file: string, at: number) => ({ file, alias: fileAlias("token", file), at })
  const owners = new Owners()
  // The developer saves a file while Claude is thinking.
  expect(owners.ownerOf(written("app/a.tsx", 900))).toBeUndefined()
  // The hooks of an edit arrive after the file was written, as they really do.
  expect(owners.ownerOf(written("app/a.tsx", 10_000))).toBeUndefined()
  owners.receive(hook("1", "prepare", 10_020, { file: fileAlias("token", "app/a.tsx") }))
  owners.receive(hook("1", "complete", 10_030, { file: fileAlias("token", "app/a.tsx") }))
  expect(owners.ownerOf(written("app/a.tsx", 10_000))?.owner).toBe("claude")
  // An edit owns its one file, and only around the time it ran.
  expect(owners.ownerOf(written("app/b.tsx", 10_000))).toBeUndefined()
  expect(owners.ownerOf(written("app/a.tsx", 15_000))).toBeUndefined()
  // A formatter rewrites the file right after.
  expect(owners.ownerOf(written("app/a.tsx", 11_500))?.tool).toBe("follow-up")

  // A command owns every file, from its start and for as long as it runs.
  owners.receive(hook("2", "prepare", 20_000, { tool: "Bash" }))
  expect(owners.ownerOf(written("app/b.tsx", 24_000))?.tool).toBe("Bash")
  owners.receive(hook("2", "complete", 26_000, { tool: "Bash" }))
  expect(owners.ownerOf(written("app/c.tsx", 25_000))?.owner).toBe("claude")
  expect(owners.ownerOf(written("app/c.tsx", 30_000))).toBeUndefined()
  // The same name again is a new run, not the end of the old one.
  owners.receive(hook("2", "prepare", 40_000, { tool: "Bash" }))
  expect(owners.ownerOf(written("app/c.tsx", 41_000))?.owner).toBe("claude")
  owners.receive(hook("2", "complete", 42_000, { tool: "Bash" }))
  // An end without a beginning still tells when the tool ran.
  owners.receive(hook("3", "complete", 50_000, { tool: "Bash", spanMs: 4000 }))
  expect(owners.ownerOf(written("app/d.tsx", 47_000))?.owner).toBe("claude")
  expect(owners.ownerOf(written("app/d.tsx", 44_000))).toBeUndefined()
})
