import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { reduceHook, textHint } from "../../src/hooks/reduce"
import { graphemes } from "../../src/overlay/typing"
import { parseClientMessage, parseEvent, parseServerMessage } from "../../src/shared/protocol"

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
  expect(events.map((event) => [event?.tool, event?.phase, event?.oldTextHint])).toEqual([
    ["Edit", "prepare", "Build faster"],
    ["Edit", "complete", "Build faster"],
    ["Write", "prepare", undefined],
    ["Write", "failed", undefined],
  ])
  expect(events[0]!.op).toBe(events[1]!.op)
  expect(events[0]!.op).not.toBe(events[2]!.op)
  for (const event of events) expect(parseEvent(event)).not.toBeNull()
})

test("reduced events carry no source, paths or raw identifiers", () => {
  const payload = {
    ...fixtures[0]!,
    prompt: "SECRET",
    cwd: root,
    tool_response: "SECRET",
    tool_input: { ...fixtures[0]!.tool_input, new_string: "SECRET", content: "SECRET" },
  }
  const text = JSON.stringify(reduceHook(payload, context))
  for (const secret of ["SECRET", root, "Hero", "sample", "op-01"])
    expect(text).not.toContain(secret)
})

test("only UI files inside the project are reported", () => {
  const path = (file_path: string) =>
    reduceHook({ ...fixtures[0]!, tool_input: { file_path, old_string: "x" } }, context)
  expect(path("app/Hero.tsx")).not.toBeNull()
  expect(path("app/new/Page.jsx")).not.toBeNull()
  expect(path("app/site.css")).not.toBeNull()
  for (const file of [
    "README.md",
    "lib/db.ts",
    "../other/Hero.tsx",
    "/etc/x.tsx",
    "node_modules/a/b.css",
    ".next/a.css",
  ])
    expect(path(file), file).toBeNull()
  symlinkSync(tmpdir(), join(root, "link"))
  expect(path("link/outside.tsx")).toBeNull()
})

test("shell commands count only for UI files they name and change", () => {
  const file = join(root, "app/Hero.tsx")
  const bash = (command: string, startedAt: number, over = {}) =>
    reduceHook(
      {
        session_id: "s",
        tool_use_id: "t",
        hook_event_name: "PostToolUse",
        tool_name: "Bash",
        cwd: root,
        duration_ms: 50,
        tool_input: { command },
        ...over,
      },
      { ...context, startedAt },
    )
  const now = Date.now()
  utimesSync(file, now / 1000, now / 1000)
  const sed = "sed -i '' 's/SECRET/New/' app/Hero.tsx && cat app/Hero.tsx"
  const event = bash(sed, now + 20)
  expect(event).toMatchObject({ tool: "Bash", phase: "complete", spanMs: 50 })
  // However long a command ran, it reaches back half a minute at most.
  expect(bash(sed, now + 20, { duration_ms: 9e6 })).toMatchObject({ spanMs: 30_000 })
  expect(parseEvent({ ...event, spanMs: 30_001 })).toBeNull()
  expect(parseEvent({ ...event, spanMs: 1.5 })).toBeNull()
  expect(parseEvent({ ...event, tool: "Edit" })).toBeNull()
  expect(event).not.toHaveProperty("oldTextHint")
  expect(parseEvent(event)).not.toBeNull()
  expect(JSON.stringify(event)).not.toContain("SECRET")
  expect(bash(`cd "${root}"; sed -i x "app/Hero.tsx"`, now, { cwd: "/" })).not.toBeNull()
  expect(
    bash(`cd "${join(root, "app")}" && sed -i x Hero.tsx; false`, now, {
      hook_event_name: "PostToolUseFailure",
    })?.phase,
  ).toBe("complete")
  expect(bash(sed, now + 60_000), "only read").toBeNull()
  expect(bash("npm run build", now + 20), "not named").toBeNull()
  expect(bash(sed, now + 20, { hook_event_name: "PreToolUse" })).toBeNull()
})

test("unsupported tools and malformed payloads are dropped", () => {
  for (const payload of [
    null,
    1,
    [],
    {},
    { ...fixtures[0]!, tool_name: "Read" },
    { ...fixtures[0]!, hook_event_name: "constructor" },
    { ...fixtures[0]!, tool_use_id: 3 },
  ])
    expect(reduceHook(payload, context)).toBeNull()
})

test("hints need exactly one visible text", () => {
  expect(textHint("<h1 style={{ fontSize: 40 }}>Build faster</h1>")).toBe("Build faster")
  expect(textHint("<h1>\n  Build\n  faster\n</h1>")).toBe("Build faster")
  expect(textHint("Build faster")).toBe("Build faster")
  expect(textHint("시작하기")).toBe("시작하기")
  for (const source of [
    "flex-start",
    "#171717",
    "max-w-md text-lg",
    "flex justify-start",
    "const a = 1",
    "// token sk_live_abc",
    "/* old note */",
    "return null",
    "user_name here",
    "key 0123456789abcdef0123456789abcdef",
    "fontSize: 40",
    "<p>One</p><p>Two</p>",
    "<p>Hi {name}</p>",
    "<p>A &amp; B</p>",
    "onClick={() => go()}",
    "",
    "x".repeat(300) + " y",
  ])
    expect(textHint(source), source).toBeUndefined()
})

test("wire validation is strict", () => {
  const event = reduceHook(fixtures[0]!, context)!
  expect(parseEvent({ ...event, new_string: "x" })).toBeNull()
  expect(parseEvent({ ...event, v: 2 })).toBeNull()
  expect(parseEvent({ ...event, op: "a/b" })).toBeNull()
  expect(parseEvent({ ...event, at: "now" })).toBeNull()
  expect(parseEvent({ ...event, oldTextHint: "x".repeat(201) })).toBeNull()
  expect(parseServerMessage("{")).toBeNull()
  expect(parseServerMessage(JSON.stringify({ type: "event", event }))).toEqual({
    type: "event",
    event,
  })
  expect(parseClientMessage('{"type":"active"}')).toBeNull()
})

test("graphemes stay whole and shaped scripts are not split", () => {
  expect(graphemes("만들기 👩🏽‍💻")).toEqual(["만", "들", "기", " ", "👩🏽‍💻"])
  expect(graphemes("مرحبا")).toBeNull()
})
