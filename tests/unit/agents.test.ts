import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { pickAgents, TARGETS, usedAgents } from "../../src/cli/agents"
import { addHooks, isEmptyObject, missingHookKeys, removeHooks } from "../../src/cli/managed"
import { reduceHook } from "../../src/hooks/reduce"
import { fileAlias } from "../../src/server/alias"
import { Owners, RUN_TOOL } from "../../src/server/owners"
import { colorOf, isAgent, nameOf } from "../../src/shared/agents"
import { parseHook, type HookV2 } from "../../src/shared/protocol"
import { tempFolder } from "./folder"

const root = tempFolder("agents")
const context = { root, run: "run", token: "token", now: 1000 }
const page = fileAlias("token", "app/page.tsx")
const patch = (...files: string[]) =>
  `*** Begin Patch\n${files.map((file) => `*** Update File: ${file}\n@@\n-a\n+b\n`).join("")}*** End Patch`

describe("what each agent sends", () => {
  const cases: [string, Record<string, unknown>, Partial<HookV2> | null][] = [
    [
      "codex",
      {
        hook_event_name: "PreToolUse",
        session_id: "s",
        cwd: root,
        tool_name: "apply_patch",
        tool_use_id: "1",
        tool_input: { command: patch("app/page.tsx") },
      },
      { phase: "prepare", tool: "apply_patch", file: page },
    ],
    [
      "cursor",
      {
        hook_event_name: "postToolUse",
        conversation_id: "s",
        cursor_version: "3",
        tool_name: "Write",
        tool_use_id: "1",
        tool_input: { file_path: join(root, "app/page.tsx") },
        duration: 12,
      },
      { phase: "complete", tool: "Write", file: page, spanMs: 12 },
    ],
    [
      "gemini",
      {
        hook_event_name: "BeforeTool",
        session_id: "s",
        cwd: root,
        tool_name: "replace",
        tool_input: { file_path: "app/page.tsx" },
      },
      { phase: "prepare", tool: "replace", file: page },
    ],
    ["gemini", { hook_event_name: "AfterAgent", session_id: "s" }, { phase: "idle" }],
    [
      "antigravity",
      {
        hookEventName: "PostToolUse",
        conversationId: "s",
        toolCall: { id: "1", name: "edit_file", args: { Path: "app/page.tsx" } },
      },
      { phase: "complete", tool: "edit_file", file: page },
    ],
    [
      "copilot",
      {
        hook_event_name: "PreToolUse",
        session_id: "s",
        cwd: root,
        tool_name: "Edit",
        tool_input: JSON.stringify({ path: "app/page.tsx" }),
      },
      { phase: "prepare", tool: "Edit", file: page },
    ],
    [
      "devin",
      {
        hook_event_name: "PreToolUse",
        session_id: "s",
        tool_name: "exec",
        tool_input: { command: "npm run format" },
      },
      { phase: "prepare", tool: "exec" },
    ],
    ["gemini", { hook_event_name: "BeforeTool", session_id: "s", tool_name: "read_file" }, null],
  ]
  for (const [agent, payload, expected] of cases)
    test(`${agent}: ${String(payload.hook_event_name ?? payload.hookEventName)}`, () => {
      const hook = reduceHook(payload, { ...context, agent })
      if (!expected) return expect(hook).toBeNull()
      expect(hook).toMatchObject({ agent, ...expected })
      expect(parseHook(JSON.parse(JSON.stringify(hook)))).not.toBeNull()
      if (!expected.file) expect(hook!.file).toBeUndefined()
      expect(JSON.stringify(hook)).not.toMatch(/page\.tsx|npm run/)
    })

  test("a patch of several files names none, and a call without an id has the same one", () => {
    const payload = {
      hook_event_name: "PreToolUse",
      session_id: "s",
      tool_name: "apply_patch",
      tool_input: { command: patch("app/a.tsx", "app/b.tsx") },
    }
    const before = reduceHook(payload, { ...context, agent: "devin" })!
    const after = reduceHook(
      { ...payload, hook_event_name: "PostToolUse" },
      { ...context, agent: "devin" },
    )!
    expect(before.file).toBeUndefined()
    expect(after.op).toBe(before.op)
  })

  test("an agent that runs the hooks of Claude Code does not get its name", () => {
    const payload = {
      hook_event_name: "PreToolUse",
      session_id: "s",
      tool_name: "Write",
      tool_input: {},
    }
    expect(reduceHook({ ...payload, tool_use_id: "1" }, context)!.agent).toBe("claude")
    expect(reduceHook({ ...payload, tool_use_id: "1", cursor_version: "3" }, context)!.agent).toBe(
      "cursor",
    )
    expect(reduceHook(payload, { ...context, env: { DEVIN_PROJECT_DIR: root } })!.agent).toBe(
      "devin",
    )
    expect(reduceHook(payload, context)).toBeNull()
  })
})

describe("hook files", () => {
  for (const target of TARGETS) {
    if (target.kind !== "entries") continue
    test(`${target.id}: added once, and removed without a trace`, () => {
      const { text, conflict } = addHooks("", target)
      expect(conflict).toBe(false)
      expect(addHooks(text, target)).toMatchObject({ text, added: [] })
      const result = removeHooks(text, missingHookKeys("", target), target)
      expect(result.state).toBe("removed")
      expect(isEmptyObject(result.text)).toBe(true)
    })
    test(`${target.id}: hooks of the user stay`, () => {
      const event = Object.keys(target.events)[0]!
      const mine = { [event]: [{ command: "echo mine" }] }
      const own = `${JSON.stringify(
        target.container ? { mine: 1, [target.container]: mine } : { mine: [], ...mine },
        null,
        2,
      )}\n`
      const added = addHooks(own, target)
      expect(added.conflict).toBe(false)
      expect(added.text).not.toBe(own)
      const back = removeHooks(added.text, missingHookKeys(own, target), target)
      // A key that the format asks for stays while there is anything to read.
      expect(JSON.parse(back.text)).toEqual({ ...target.required, ...JSON.parse(own) })
    })
  }

  test("copilot: every event has a list of hooks, without which it skips the file", () => {
    const copilot = TARGETS.find(({ id }) => id === "copilot")!
    const file = JSON.parse(copilot.kind === "file" ? copilot.text : "") as {
      version: number
      hooks: Record<string, { type: string; bash: string }[]>
    }
    expect(file.version).toBe(1)
    expect(Object.keys(file.hooks)).toContain("PreToolUse")
    for (const hooks of Object.values(file.hooks))
      expect(hooks).toEqual([expect.objectContaining({ type: "command" })])
  })

  test("agents are picked by name, or by the folders they leave", () => {
    expect(pickAgents("codex, Gemini")).toMatchObject({
      targets: [{ id: "codex" }, { id: "gemini" }],
    })
    expect(pickAgents("all")).toEqual({ targets: TARGETS })
    expect(pickAgents("codex,emacs")).toEqual({ unknown: "emacs" })
    const [app, home] = [join(root, "one"), join(root, "home")]
    for (const folder of [join(app, ".cursor"), join(app, ".github"), join(home, ".codex")])
      mkdirSync(folder, { recursive: true })
    expect(usedAgents(app, home).map(({ id }) => id)).toEqual(["claude", "codex", "cursor"])
  })
})

describe("several agents at once", () => {
  const hook = (agent: string, phase: HookV2["phase"], at: number, over: Partial<HookV2> = {}) =>
    ({ v: 2, run: "r", session: agent, op: "1", phase, agent, tool: "Bash", at, ...over }) as HookV2
  const change = (file: string, at: number) => ({ file, alias: fileAlias("token", file), at })

  test("the one that names the file made it, and otherwise the one that began last", () => {
    const owners = new Owners()
    owners.receive(hook("claude", "prepare", 1000, { file: fileAlias("token", "a.tsx") }))
    owners.receive(hook("codex", "prepare", 2000))
    expect(owners.ownerOf(change("a.tsx", 2500))?.owner).toBe("claude")
    expect(owners.ownerOf(change("b.tsx", 2500))?.owner).toBe("codex")
    owners.receive(hook("codex", "complete", 3000))
    // A formatter that follows belongs to whoever wrote the file.
    expect(owners.ownerOf(change("b.tsx", 4000))).toEqual({ owner: "codex", tool: "follow-up" })
  })

  test("a wrapped agent that no longer reports is not running any more", () => {
    const owners = new Owners()
    owners.receive(hook("aider", "prepare", 1000, { tool: RUN_TOOL }))
    owners.receive(hook("aider", "prepare", 60_000, { tool: RUN_TOOL }))
    expect(owners.ownerOf(change("a.tsx", 30_000))?.owner).toBe("aider")
    expect(owners.ownerOf(change("b.tsx", 65_000))?.owner).toBe("aider")
    expect(owners.ownerOf(change("c.tsx", 75_000))).toBeUndefined()
  })
})

test("every agent has a color of its own", () => {
  const known = [
    "claude",
    "codex",
    "cursor",
    "gemini",
    "antigravity",
    "copilot",
    "devin",
    "opencode",
  ]
  expect(new Set(known.map(colorOf)).size).toBe(known.length)
  expect(colorOf("aider")).toBe(colorOf("aider"))
  expect(known.map(colorOf)).not.toContain(colorOf("aider"))
  expect(colorOf("constructor")).toMatch(/^#/)
})

test("names of agents", () => {
  expect(nameOf("opencode")).toBe("OpenCode")
  expect(nameOf("aider")).toBe("Aider")
  expect(nameOf("constructor")).toBe("Constructor")
  for (const bad of ["user", "", "<b>", "a b", "x".repeat(30), 1]) expect(isAgent(bad)).toBe(false)
})
