import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { HOOK_MATCHER } from "../../src/cli/agents"
import { fileAlias, READ_ONLY, reduceHook } from "../../src/hooks/reduce"
import { Owners } from "../../src/server/owners"
import { tokenDelta, tokensOf } from "../../src/server/tokens"
import { graphemes } from "../../src/overlay/typing"
import {
  fingerprint,
  parseClientMessage,
  parseHook,
  parseServerMessage,
} from "../../src/shared/protocol"

const root = mkdtempSync(join(tmpdir(), "hotpaint unit "))
mkdirSync(join(root, "app"))
writeFileSync(join(root, "app/Hero.tsx"), "")
const context = { root, run: "run", token: "token", now: 1 }
type Payload = { tool_input: Record<string, unknown> } & Record<string, unknown>
const fixtures = (JSON.parse(readFileSync("fixtures/events.json", "utf8")) as Payload[]).map(
  (event) => ({
    ...event,
    tool_input: { ...event.tool_input, file_path: join(root, "app/Hero.tsx") },
  }),
)

test("fixture payloads reduce to the four expected phases", () => {
  const events = fixtures.map((payload) => reduceHook(payload, context))
  expect(events.map((event) => [event?.tool, event?.phase])).toEqual([
    ["Edit", "prepare"],
    ["Edit", "complete"],
    ["Write", "prepare"],
    ["Write", "failed"],
  ])
  expect(events[0]!.op).toBe(events[1]!.op)
  expect(events[0]!.op).not.toBe(events[2]!.op)
  // The bridge finds the same name for the file it sees change.
  expect(events[0]!.file).toBe(fileAlias("token", "app/Hero.tsx"))
  for (const event of events) expect(parseHook(event)).not.toBeNull()
})

test("reduced events carry no source, paths, commands or raw identifiers", () => {
  const payload = {
    ...fixtures[0]!,
    prompt: "SECRET",
    cwd: root,
    tool_response: "SECRET",
    tool_input: { ...fixtures[0]!.tool_input, new_string: "SECRET", content: "SECRET" },
  }
  const shell = {
    ...payload,
    tool_name: "Bash",
    tool_input: { command: "echo SECRET > app/Hero.tsx" },
  }
  for (const event of [reduceHook(payload, context), reduceHook(shell, context)]) {
    const text = JSON.stringify(event)
    for (const secret of ["SECRET", root, "Hero", "sample", "op-01"])
      expect(text).not.toContain(secret)
  }
})

test("a tool that names a file counts only for a UI file that is not a dependency", () => {
  const path = (file_path: string) =>
    reduceHook({ ...fixtures[0]!, tool_input: { file_path, old_string: "x" } }, context)
  for (const file of [
    "app/Hero.tsx",
    "app/new/Page.jsx",
    "app/site.css",
    "lib/data.ts",
    "app/build/page.tsx",
    // Shared packages of a workspace. The bridge knows whether it watches this one.
    "../ui/Button.tsx",
  ])
    expect(path(file)?.file, file).toBe(fileAlias("token", file))
  for (const file of [
    "README.md",
    "../ui/README.md",
    "../ui/node_modules/a/b.css",
    "node_modules/a/b.css",
    ".next/a.css",
  ])
    expect(path(file), file).toBeNull()
  // A link stands for the file it leads to.
  symlinkSync(join(root, "app"), join(root, "link"))
  expect(path("link/Hero.tsx")?.file).toBe(fileAlias("token", "app/Hero.tsx"))
})

test("any tool that can write is reported, with its time and without a file", () => {
  const tool = (tool_name: string, over = {}) =>
    reduceHook({ ...fixtures[0]!, tool_name, tool_input: { command: "x" }, ...over }, context)
  for (const name of ["Bash", "mcp__files__write", "NotebookEdit"]) {
    expect(tool(name)).toMatchObject({ tool: name, phase: "prepare", at: 1 })
    expect(tool(name)).not.toHaveProperty("file")
  }
  expect(tool("Bash", { hook_event_name: "PostToolUse", duration_ms: 50 })).toMatchObject({
    phase: "complete",
    spanMs: 50,
  })
  expect(tool("Bash", { hook_event_name: "PostToolUseFailure" })?.phase).toBe("failed")
})

test("tools that only read and malformed payloads are dropped", () => {
  for (const payload of [
    null,
    1,
    [],
    {},
    { ...fixtures[0]!, tool_name: "Read" },
    { ...fixtures[0]!, tool_name: "Grep" },
    { ...fixtures[0]!, tool_name: "bad name" },
    { ...fixtures[0]!, hook_event_name: "constructor" },
    { ...fixtures[0]!, tool_use_id: 3 },
  ])
    expect(reduceHook(payload, context)).toBeNull()
  // The installed matcher keeps the same tools from starting a process at all.
  const matcher = new RegExp(HOOK_MATCHER)
  for (const name of READ_ONLY) expect(matcher.test(name), name).toBe(false)
  for (const name of ["Edit", "Write", "Bash", "Task", "mcp__x__y", "ReadMe"])
    expect(matcher.test(name), name).toBe(true)
})

test("wire validation is strict", () => {
  const hook = reduceHook(fixtures[0]!, context)!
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

test("a source change is told by the texts and class names that came and went", () => {
  const before = `<h1 className="mt-3 text-xl">Build faster</h1>\n<p>{count} items</p>\nconst a = { tint: "bg-oat" }`
  const after = `<h1 className="mt-8 text-xl">Build something\n  amazing</h1>\n<p>{count} items</p>\nconst a = { tint: "bg-butter" }`
  const { removed, added } = tokenDelta(before, after)
  expect(removed).toEqual(
    expect.arrayContaining(["t:Build faster", "w:mt-3", "w:bg-oat", "t:bg-oat"]),
  )
  expect(added).toEqual(
    expect.arrayContaining(["t:Build something amazing", "w:mt-8", "w:bg-butter"]),
  )
  // What stayed is not part of the change.
  for (const token of [...removed, ...added]) {
    expect(token).not.toBe("w:text-xl")
    expect(token).not.toContain("items")
  }
  // A formatter that only moves text around changes nothing a page could show.
  expect(tokenDelta("<p>One two</p>", "<p>\n  One\n  two\n</p>")).toEqual({
    removed: [],
    added: [],
  })
  // The same word on both sides gives the same fingerprint, another salt another one.
  expect(fingerprint("s", "t:Hi")).toBe(fingerprint("s", "t:Hi"))
  expect(fingerprint("s", "t:Hi")).not.toBe(fingerprint("z", "t:Hi"))
  expect(fingerprint("s", "t:Hi")).toMatch(/^[a-z0-9]{2,16}$/)
})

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

test("graphemes stay whole and shaped scripts are not split", () => {
  expect(graphemes("만들기 👩🏽‍💻")).toEqual(["만", "들", "기", " ", "👩🏽‍💻"])
  expect(graphemes("مرحبا")).toBeNull()
})

test("a tool that waits for the user or a subagent claims nothing", () => {
  for (const tool_name of ["AskUserQuestion", "ExitPlanMode", "Agent", "Task"])
    expect(
      reduceHook({ ...fixtures[0]!, tool_name, tool_input: {} }, context),
      tool_name,
    ).toBeNull()
  expect(reduceHook({ ...fixtures[0]!, tool_name: "Bash", tool_input: {} }, context)).not.toBeNull()
})

test("text in the source is compared as the page shows it", () => {
  expect([...tokensOf("<p>Don&apos;t &#8211; stop&hellip;</p>").keys()]).toContain(
    "t:Don't – stop…",
  )
  expect([...tokensOf("const a = 'it\\'s'").keys()]).toContain("t:it's")
})
