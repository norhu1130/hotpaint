import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"
import { HOOK_MATCHER } from "../../src/cli/agents"
import { READ_ONLY, reduceHook } from "../../src/hooks/reduce"
import { fileAlias } from "../../src/server/alias"
import { parseHook } from "../../src/shared/protocol"
import { tempFolder } from "./folder"

const root = tempFolder("unit")
mkdirSync(join(root, "app"))
writeFileSync(join(root, "app/Hero.tsx"), "")
const context = { root, run: "run", token: "token", now: 1 }
type Payload = { tool_input: Record<string, unknown> } & Record<string, unknown>
const fixtures = (JSON.parse(readFileSync("tests/unit/events.json", "utf8")) as Payload[]).map(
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

test("a tool that waits for the user or a subagent claims nothing", () => {
  for (const tool_name of ["AskUserQuestion", "ExitPlanMode", "Agent", "Task"])
    expect(
      reduceHook({ ...fixtures[0]!, tool_name, tool_input: {} }, context),
      tool_name,
    ).toBeNull()
  expect(reduceHook({ ...fixtures[0]!, tool_name: "Bash", tool_input: {} }, context)).not.toBeNull()
})

// Only where the system does not tell the two apart, as on macOS and Windows.
test.runIf(existsSync(join(root, "APP/HERO.tsx")))(
  "a file named in other capital letters is the same file",
  () => {
    const event = reduceHook(
      { ...fixtures[0]!, tool_input: { file_path: join(root, "APP/Hero.tsx"), old_string: "x" } },
      context,
    )
    expect(event?.file).toBe(fileAlias("token", "app/Hero.tsx"))
  },
)

test("a tool of a subagent is marked, and so is a turn that leaves one at work", () => {
  const of = (over: object) => reduceHook({ ...fixtures[0]!, ...over }, context)
  expect(of({})).not.toHaveProperty("sub")
  expect(of({ agent_id: "a1", agent_type: "Explore" })?.sub).toBe(true)
  const turn = (background_tasks?: unknown) =>
    of({ hook_event_name: "Stop", background_tasks })?.sub ?? false
  expect(
    turn([
      { id: "1", type: "shell" },
      { id: "2", type: "subagent" },
    ]),
  ).toBe(true)
  // A server in the background writes nothing for the agent. Older versions say nothing.
  for (const tasks of [[{ id: "1", type: "shell" }], [], undefined, "x", [null]])
    expect(turn(tasks)).toBe(false)
  expect(parseHook(of({ agent_id: "a1" }))?.sub).toBe(true)
})
