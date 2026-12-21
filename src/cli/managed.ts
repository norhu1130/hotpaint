import { applyEdits, modify, parse, parseTree, type ParseError } from "jsonc-parser"

/** Text fragments Hotpaint owns inside user files, plus the edits that add and remove them. */

export const HOOK_EVENTS = ["PreToolUse", "PostToolUse", "PostToolUseFailure", "Stop"] as const

/**
 * Any tool can write a file: a shell command, a subagent, an MCP server. Only tools that are
 * known to read are left out, to save starting a process for each of them.
 */
export const HOOK_MATCHER = "^(?!(Read|Glob|Grep|WebFetch|WebSearch|TodoWrite|ToolSearch)$)"
export const hookEntry = (event: string) => ({
  // The end of a turn is not about a tool and takes no matcher.
  ...(event === "Stop" ? {} : { matcher: HOOK_MATCHER }),
  hooks: [
    {
      type: "command",
      command: 'node "$CLAUDE_PROJECT_DIR/node_modules/hotpaint/dist/hook.cjs"',
      // The beginning of a tool is waited for, so that the bridge knows whose a file change
      // is before the page shows it. That costs the tool a few hundredths of a second.
      ...(event === "PreToolUse" ? {} : { async: true }),
    },
  ],
})
const HOOK_MARK = "hotpaint/dist/hook.cjs"

const BLOCK_BEGIN = "// hotpaint:begin"
const BLOCK_END = "// hotpaint:end"
export const CLIENT_BLOCK = [
  BLOCK_BEGIN,
  'if (process.env.NODE_ENV === "development") {',
  '  void import("hotpaint/client")',
  "}",
  BLOCK_END,
].join("\n")

export type Removal = { text: string; state: "removed" | "absent" | "conflict" }

const eolOf = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n")

export function addClientBlock(text: string): string {
  const eol = eolOf(text)
  const block = CLIENT_BLOCK.replaceAll("\n", eol)
  if (text === "") return block + eol
  return `${text}${text.endsWith("\n") ? "" : eol}${eol}${block}${eol}`
}

export const hasClientBlock = (text: string) =>
  text.includes(BLOCK_BEGIN) || text.includes("hotpaint/client")

export function removeClientBlock(text: string): Removal {
  if (!hasClientBlock(text)) return { text, state: "absent" }
  const eol = eolOf(text)
  const block = CLIENT_BLOCK.replaceAll("\n", eol)
  const start = text.indexOf(block)
  if (start < 0) return { text, state: "conflict" }
  let head = text.slice(0, start)
  let tail = text.slice(start + block.length)
  // Take back the blank line and line ending that came with the block.
  if (tail.startsWith(eol)) tail = tail.slice(eol.length)
  if (head.endsWith(eol + eol)) head = head.slice(0, -eol.length)
  const rest = head + tail
  return hasClientBlock(rest) ? { text, state: "conflict" } : { text: rest, state: "removed" }
}

/** Claude settings are strict JSON. Comments or syntax errors mean hands off. */
export function parseSettings(text: string): Record<string, unknown> | null {
  const errors: ParseError[] = []
  const value: unknown = parse(text, errors, { disallowComments: true })
  if (errors.length > 0 || typeof value !== "object" || value === null || Array.isArray(value))
    return null
  return value as Record<string, unknown>
}

function formatOf(text: string) {
  const indent = /^([ \t]+)\S/m.exec(text)?.[1] ?? "  "
  return {
    formattingOptions: {
      insertSpaces: !indent.startsWith("\t"),
      tabSize: indent.startsWith("\t") ? 1 : indent.length,
      eol: eolOf(text),
    },
  }
}

const isOwn = (entry: unknown, event: string) =>
  JSON.stringify(entry) === JSON.stringify(hookEntry(event))

/** What earlier versions wrote. Still Hotpaint's own, so an upgrade replaces it. */
const formerEntries = (event: string) => {
  const command = { ...hookEntry(event).hooks[0]!, async: true }
  return [
    { ...hookEntry(event), hooks: [command] },
    {
      matcher: event === "PreToolUse" ? "^(Edit|Write)$" : "^(Edit|Write|Bash)$",
      hooks: [command],
    },
  ].map((entry) => JSON.stringify(entry))
}
const wasOwn = (entry: unknown, event: string) =>
  !isOwn(entry, event) && formerEntries(event).includes(JSON.stringify(entry))
const mentions = (entry: unknown) => (JSON.stringify(entry) ?? "").includes(HOOK_MARK)

function entriesOf(text: string, event: string): unknown[] | null {
  const hooks = parseSettings(text)?.hooks as Record<string, unknown> | undefined
  if (hooks === undefined) return []
  if (typeof hooks !== "object" || hooks === null || Array.isArray(hooks)) return null
  const entries = hooks[event]
  return entries === undefined ? [] : Array.isArray(entries) ? entries : null
}

export type HookPlan = { text: string; added: string[]; conflict: boolean }

export function addHooks(text: string): HookPlan {
  const added: string[] = []
  let next = text.trim() === "" ? "{}\n" : text
  for (const event of HOOK_EVENTS) {
    const entries = entriesOf(next, event)
    if (entries === null) return { text, added: [], conflict: true }
    if (entries.some((entry) => isOwn(entry, event))) continue
    const former = entries.findIndex((entry) => wasOwn(entry, event))
    if (former >= 0) {
      const edits = modify(next, ["hooks", event, former], hookEntry(event), formatOf(next))
      next = applyEdits(next, edits)
      continue
    }
    if (entries.some(mentions)) return { text, added: [], conflict: true }
    const exists = entries.length > 0 || hasKey(next, ["hooks", event])
    const edits = exists
      ? modify(next, ["hooks", event, entries.length], hookEntry(event), {
          ...formatOf(next),
          isArrayInsertion: true,
        })
      : modify(next, ["hooks", event], [hookEntry(event)], formatOf(next))
    next = applyEdits(next, edits)
    added.push(event)
  }
  return { text: next, added, conflict: false }
}

function hasKey(text: string, path: string[]): boolean {
  let value: unknown = parseSettings(text)
  for (const key of path) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return false
    value = (value as Record<string, unknown>)[key]
  }
  return true
}

/** Remove exact entries. Containers disappear only when `init` created them. */
export function removeHooks(text: string, created: string[]): Removal {
  if (parseSettings(text) === null)
    return { text, state: text.includes(HOOK_MARK) ? "conflict" : "absent" }
  let next = text
  let state: Removal["state"] = "absent"
  for (const event of HOOK_EVENTS) {
    const entries = entriesOf(next, event) ?? []
    for (let index = entries.length - 1; index >= 0; index--) {
      if (isOwn(entries[index], event) || wasOwn(entries[index], event)) {
        const path = entries.length === 1 && created.includes(event) ? [event] : [event, index]
        next = applyEdits(next, modify(next, ["hooks", ...path], undefined, formatOf(next)))
        if (state === "absent") state = "removed"
      } else if (mentions(entries[index])) state = "conflict"
    }
  }
  const hooks = parseSettings(next)?.hooks
  if (created.includes("hooks") && hooks && Object.keys(hooks).length === 0)
    next = applyEdits(next, modify(next, ["hooks"], undefined, formatOf(next)))
  return { text: next, state }
}

/** Containers that `addHooks` would have to create in this file. */
export function missingHookKeys(text: string): string[] {
  const missing: string[] = HOOK_EVENTS.filter((event) => !hasKey(text, ["hooks", event]))
  return hasKey(text, ["hooks"]) ? missing : ["hooks", ...missing]
}

export function setDevScript(text: string, command: string): string {
  return applyEdits(text, modify(text, ["scripts", "dev"], command, formatOf(text)))
}

export const isEmptyObject = (text: string) =>
  text.trim() === "" || (parseTree(text)?.type === "object" && !parseTree(text)?.children?.length)
