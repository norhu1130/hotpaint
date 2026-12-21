import { describe, expect, test } from "vitest"
import {
  HOOK_EVENTS,
  addClientBlock,
  addHooks,
  hookEntry,
  missingHookKeys,
  removeClientBlock,
  removeHooks,
  setDevScript,
} from "../../src/cli/managed"
import { lstatSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseNextDev, writeText } from "../../src/cli/project"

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
    const former = addHooks("").text.replace(
      /("command": "[^\n]+")(\s+\}\s+\]\s+\}\s+\],\s+"PostToolUse")/,
      '$1,\n          "async": true$2',
    )
    expect(JSON.parse(former).hooks.PreToolUse[0].hooks[0].async).toBe(true)
    const upgraded = addHooks(former)
    expect(upgraded.conflict).toBe(false)
    expect(JSON.parse(upgraded.text)).toEqual(JSON.parse(addHooks("").text))
    expect(removeHooks(former, ["hooks", ...HOOK_EVENTS]).state).toBe("removed")
    const first = JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: "^(Edit|Write)$", hooks: [{ ...hookEntry("Stop").hooks[0] }] }],
      },
    })
    expect(JSON.parse(addHooks(first).text).hooks.PreToolUse).toEqual([hookEntry("PreToolUse")])
  })
  test("unexpected shapes are refused", () => {
    expect(addHooks('{"hooks": []}').conflict).toBe(true)
    expect(addHooks('{"hooks": {"PreToolUse": {}}}').conflict).toBe(true)
  })
  test("the command quotes a path with spaces", () => {
    expect(hookEntry("PreToolUse").hooks[0]!.command).toMatch(/^node "\$CLAUDE_PROJECT_DIR\//)
  })
})

test("only plain next dev scripts are accepted", () => {
  expect(parseNextDev("next dev")).toEqual([])
  expect(parseNextDev("next dev --turbopack -p 4000")).toEqual(["--turbopack", "-p", "4000"])
  for (const script of [
    "next",
    "next build",
    "PORT=1 next dev",
    "next dev && x",
    "next dev -p $PORT",
    "concurrently 'next dev'",
    "next dev; rm x",
  ])
    expect(parseNextDev(script), script).toBeNull()
})

test("the script edit leaves the rest of package.json alone", () => {
  const text = '{\n\t"name": "x",\n\t"files": ["a", "b"],\n\t"scripts": { "dev": "next dev" }\n}\n'
  expect(setDevScript(text, "hotpaint dev -- next dev")).toBe(
    text.replace("next dev", "hotpaint dev -- next dev"),
  )
})

test("writing through a link keeps the link", () => {
  const folder = mkdtempSync(join(tmpdir(), "hotpaint link "))
  const real = join(folder, "real.json")
  const link = join(folder, "link.json")
  writeFileSync(real, "{}", { mode: 0o600 })
  symlinkSync(real, link)
  writeText(link, '{"a":1}')
  expect(lstatSync(link).isSymbolicLink()).toBe(true)
  expect(readFileSync(real, "utf8")).toBe('{"a":1}')
  expect(lstatSync(real).mode & 0o777).toBe(0o600)
})
