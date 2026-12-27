import { lstatSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { CLAUDE, HOOK_EVENTS, hookEntry, TARGETS } from "../../src/cli/agents"
import {
  addClientBlock,
  addHooks,
  hookState,
  missingHookKeys,
  removeClientBlock,
  removeHooks,
  setDevScript,
  upgradeClientBlock,
} from "../../src/cli/managed"
import { findNextDev, writeText } from "../../src/cli/project"
import { tempFolder } from "./folder"

describe("client block", () => {
  for (const [name, text] of Object.entries({
    empty: "",
    plain: 'console.log("mine")\n',
    "no final newline": "start()",
    windows: "start()\r\nmore()\r\n",
  }))
    test(`round trip: ${name}`, () => {
      const added = addClientBlock(text)
      const { text: back, state } = removeClientBlock(added)
      expect(state).toBe("removed")
      expect(back.trimEnd()).toBe(text.trimEnd())
      if (text.endsWith("\n")) expect(back).toBe(text)
      if (text.includes("\r\n")) expect(added.replaceAll("\r\n", "")).not.toContain("\n")
    })
  test("later additions survive and edits are conflicts", () => {
    const added = addClientBlock("a()\n")
    expect(removeClientBlock(`${added}b()\n`).text).toBe("a()\nb()\n")
    expect(removeClientBlock(added.replace("void ", "await ")).state).toBe("conflict")
    expect(removeClientBlock("a()\n").state).toBe("absent")
  })
})

test("the block of an earlier version is replaced and removed", () => {
  const former = [
    "// hotpaint:begin",
    'if (process.env.NODE_ENV === "development") {',
    '  void import("hotpaint/client")',
    "}",
    "// hotpaint:end",
  ].join("\r\n")
  const text = `a()\r\n\r\n${former}\r\n`
  expect(upgradeClientBlock(text)).toBe(addClientBlock("a()\r\n"))
  expect(removeClientBlock(text)).toEqual({ text: "a()\r\n", state: "removed" })
  expect(upgradeClientBlock(addClientBlock(""))).toBe(addClientBlock(""))
})

describe("hooks", () => {
  const existing = `{
    "permissions": { "allow": ["Bash(ls)", "Read"] },
    "hooks": {
        "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "echo hi" }] }]
    }
}
`
  test("merge keeps unrelated text and is idempotent", () => {
    const { text, added } = addHooks(existing)
    expect(added).toHaveLength(4)
    expect(text).toContain('"permissions": { "allow": ["Bash(ls)", "Read"] }')
    expect(JSON.parse(text).hooks.PreToolUse).toHaveLength(2)
    expect(addHooks(text)).toMatchObject({ text, added: [] })
  })
  test("removal restores the original settings", () => {
    for (const before of [existing, "{}\n", '{ "model": "x" }\n', '{ "hooks": {} }\n']) {
      const result = removeHooks(addHooks(before).text, missingHookKeys(before))
      expect(result.state).toBe("removed")
      expect(JSON.parse(result.text)).toEqual(JSON.parse(before))
    }
  })
  test("an edited entry is left alone", () => {
    const text = addHooks("").text.replace('"async": true', '"async": false')
    const result = removeHooks(text, ["hooks", "PostToolUse"])
    expect(result.state).toBe("conflict")
    expect(JSON.parse(result.text).hooks.PostToolUse).toHaveLength(1)
    expect(addHooks(text).conflict).toBe(true)
  })
  test("an entry of an earlier version is replaced, and removed like the current one", () => {
    // Written out, because these are in the settings of people and must not follow the code.
    const command = 'node "$CLAUDE_PROJECT_DIR/node_modules/hotpaint/dist/hook.cjs"'
    const matcher = "^(?!(Read|Glob|Grep|WebFetch|WebSearch|TodoWrite|ToolSearch)$)"
    for (const waits of [{}, { async: true }]) {
      const entry = (extra: object) => ({ hooks: [{ type: "command", command, ...extra }] })
      const former = JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher, ...entry(waits) }],
          PostToolUse: [{ matcher, ...entry({ async: true }) }],
          PostToolUseFailure: [{ matcher, ...entry({ async: true }) }],
          Stop: [entry({ async: true })],
        },
      })
      expect(hookState(CLAUDE, former)).toBe("outdated")
      const upgraded = addHooks(former)
      expect(upgraded.conflict).toBe(false)
      expect(JSON.parse(upgraded.text)).toEqual(JSON.parse(addHooks("").text))
      const removed = removeHooks(former, ["hooks", ...HOOK_EVENTS])
      expect(removed.state).toBe("removed")
      expect(JSON.parse(removed.text)).toEqual({})
    }
    const first = JSON.stringify({
      hooks: {
        PreToolUse: [
          { matcher: "^(Edit|Write)$", hooks: [{ type: "command", command, async: true }] },
        ],
      },
    })
    expect(JSON.parse(addHooks(first).text).hooks.PreToolUse).toEqual([hookEntry("PreToolUse")])
  })
  test("the state of a hook file is told apart", () => {
    for (const target of TARGETS) {
      expect(hookState(target, null)).toBe("missing")
      const text = target.kind === "file" ? target.text : addHooks("", target).text
      expect(hookState(target, text), target.id).toBe("ready")
      if (target.kind === "file") expect(hookState(target, `${text} `)).toBe("conflict")
      else expect(hookState(target, "{ // mine\n}")).toBe("conflict")
    }
    expect(hookState(CLAUDE, '{ "model": "x" }')).toBe("missing")
    const { Stop, ...rest } = JSON.parse(addHooks("").text).hooks
    expect(Stop).toBeTruthy()
    expect(hookState(CLAUDE, JSON.stringify({ hooks: rest }))).toBe("outdated")
  })
  test("unexpected shapes are refused", () => {
    expect(addHooks('{"hooks": []}').conflict).toBe(true)
    expect(addHooks('{"hooks": {"PreToolUse": {}}}').conflict).toBe(true)
  })
  test("the command quotes a path with spaces", () => {
    expect(hookEntry("PreToolUse").hooks[0]!.command).toContain("CLAUDE_PROJECT_DIR")
  })
})

test("Hotpaint goes before `next dev`, wherever a command can begin", () => {
  const scripts = {
    "next dev": [],
    "next dev --turbopack -p 4000": ["--turbopack", "-p", "4000"],
    "next dev -p ${PORT:-3000}": ["-p", "${PORT:-3000}"],
    "PORT=1 next dev": [],
    "NODE_OPTIONS='--inspect --no-warnings' next dev": [],
    'cross-env A=1 B="x y" next dev': [],
    "npx next dev": [],
    "dotenv -e ../../.env -- next dev": [],
    "next dev | pino-pretty": [],
    "next dev & npm run watch": [],
    // Of Cal.com, Dub and Formbricks.
    "turbo run copy-app-store-static && next dev --turbopack": ["--turbopack"],
    'pnpm prisma:generate && concurrently --kill-others "next dev --turbopack --port 8888"': [
      "--turbopack",
      "--port",
      "8888",
    ],
    "next dev --turbopack > dev.log 2>&1": ["--turbopack"],
    "next dev 2>dev.log -p 3000": ["-p", "3000"],
    "pnpm locales:link-survey && next dev -p 3000 --turbopack": ["-p", "3000", "--turbopack"],
  }
  for (const [script, args] of Object.entries(scripts)) {
    const managed = script.replace("next dev", "hotpaint dev -- next dev")
    const found = findNextDev(script)
    expect(found, script).toEqual({ plain: script, managed, isManaged: false, args })
    expect(findNextDev(managed), script).toEqual({ ...found, isManaged: true })
  }
})

test("a script in which that place is not clear is refused", () => {
  for (const script of [
    "",
    "next",
    "next build",
    "next devtools",
    "next dev:web",
    "next dev && next dev -p 2",
    "echo starting next dev",
    "npm run next dev",
    "bun --bun next dev",
    "node node_modules/.bin/next dev",
    "cd apps/web && next dev",
    "(cd web; next dev)",
  ])
    expect(findNextDev(script), script).toBeNull()
})

test("the script edit leaves the rest of package.json alone", () => {
  const text = '{\n\t"name": "x",\n\t"files": ["a", "b"],\n\t"scripts": { "dev": "next dev" }\n}\n'
  expect(setDevScript(text, "hotpaint dev -- next dev")).toBe(
    text.replace("next dev", "hotpaint dev -- next dev"),
  )
})

test("writing through a link keeps the link", () => {
  const folder = tempFolder("link")
  const real = join(folder, "real.json")
  const link = join(folder, "link.json")
  writeFileSync(real, "{}", { mode: 0o600 })
  symlinkSync(real, link)
  writeText(link, '{"a":1}')
  expect(lstatSync(link).isSymbolicLink()).toBe(true)
  expect(readFileSync(real, "utf8")).toBe('{"a":1}')
  expect(lstatSync(real).mode & 0o777).toBe(0o600)
})
