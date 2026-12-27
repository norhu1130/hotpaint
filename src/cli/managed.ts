import { applyEdits, modify, parse, parseTree, type ParseError } from "jsonc-parser"
import { CLAUDE, sameButApps, type Target } from "./agents"

/** Text fragments Hotpaint owns inside user files, plus the edits that add and remove them. */

const BLOCK_BEGIN = "// hotpaint:begin"
const BLOCK_END = "// hotpaint:end"
export const CLIENT_BLOCK = [
  BLOCK_BEGIN,
  'if (process.env.NODE_ENV === "development") {',
  // A deployment may leave out dev dependencies and still check the types.
  "  // eslint-disable-next-line",
  "  // @ts-ignore: only installed for development",
  '  void import("hotpaint/client")',
  "}",
  BLOCK_END,
].join("\n")
/** What earlier versions wrote. */
const FORMER_BLOCK = [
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

/** The block of an earlier version in its place. The text itself when there is none. */
export function upgradeClientBlock(text: string): string {
  const eol = eolOf(text)
  return text.replace(FORMER_BLOCK.replaceAll("\n", eol), () => CLIENT_BLOCK.replaceAll("\n", eol))
}

export function removeClientBlock(text: string): Removal {
  if (!hasClientBlock(text)) return { text, state: "absent" }
  const eol = eolOf(text)
  const block = [CLIENT_BLOCK, FORMER_BLOCK]
    .map((known) => known.replaceAll("\n", eol))
    .find((known) => text.includes(known))
  const start = block === undefined ? -1 : text.indexOf(block)
  if (block === undefined) return { text, state: "conflict" }
  let head = text.slice(0, start)
  let tail = text.slice(start + block.length)
  // Take back the blank line and line ending that came with the block.
  if (tail.startsWith(eol)) tail = tail.slice(eol.length)
  if (head.endsWith(eol + eol)) head = head.slice(0, -eol.length)
  const rest = head + tail
  return hasClientBlock(rest) ? { text, state: "conflict" } : { text: rest, state: "removed" }
}

/** Hook files are strict JSON. Comments or syntax errors mean hands off. */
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

type Entries = Extract<Target, { kind: "entries" }>

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const isOwn = (target: Entries, event: string, entry: unknown) => same(entry, target.events[event])
/** What earlier versions wrote, or `init` in another app. Still Hotpaint's own, so it is replaced. */
const wasOwn = (target: Entries, event: string, entry: unknown) =>
  !isOwn(target, event, entry) &&
  (sameButApps(JSON.stringify(entry) ?? "", JSON.stringify(target.events[event])) ||
    (target.former?.(event) ?? []).some((former) => same(former, entry)))
const mentions = (entry: unknown) =>
  /hotpaint\/(dist\/hook\.cjs|hook\b)/.test(JSON.stringify(entry) ?? "")

const pathOf = (target: Entries, ...rest: (string | number)[]) =>
  target.container === null ? rest : [target.container, ...rest]

function entriesOf(text: string, target: Entries, event: string): unknown[] | null {
  const top = parseSettings(text)
  const events = (target.container === null ? top : top?.[target.container]) as
    Record<string, unknown> | null | undefined
  if (events === undefined) return []
  if (typeof events !== "object" || events === null || Array.isArray(events)) return null
  const entries = events[event]
  return entries === undefined ? [] : Array.isArray(entries) ? entries : null
}

type HookPlan = { text: string; added: string[]; conflict: boolean }

export function addHooks(text: string, target: Entries = CLAUDE): HookPlan {
  const added: string[] = []
  let next = text.trim() === "" ? "{}\n" : text
  for (const [key, value] of Object.entries(target.required ?? {}))
    if (!hasKey(next, [key])) next = applyEdits(next, modify(next, [key], value, formatOf(next)))
  for (const [event, entry] of Object.entries(target.events)) {
    const entries = entriesOf(next, target, event)
    if (entries === null) return { text, added: [], conflict: true }
    if (entries.some((other) => isOwn(target, event, other))) continue
    const path = pathOf(target, event)
    const former = entries.findIndex((other) => wasOwn(target, event, other))
    if (former >= 0) {
      next = applyEdits(next, modify(next, [...path, former], entry, formatOf(next)))
      continue
    }
    if (entries.some(mentions)) return { text, added: [], conflict: true }
    const edits = hasKey(next, path)
      ? modify(next, [...path, entries.length], entry, {
          ...formatOf(next),
          isArrayInsertion: true,
        })
      : modify(next, path, [entry], formatOf(next))
    next = applyEdits(next, edits)
    added.push(event)
  }
  return { text: next, added, conflict: false }
}

/** The file with Hotpaint's hooks in it, or null when that cannot be done safely. */
export function hookFile(target: Target, text: string | null): string | null {
  if (target.kind === "file")
    return !text?.trim() || sameButApps(text, target.text) ? target.text : null
  if (text !== null && text.trim() !== "" && !parseSettings(text)) return null
  const hooks = addHooks(text ?? "", target)
  return hooks.conflict ? null : hooks.text
}

type HookState = "ready" | "missing" | "outdated" | "conflict"

/** What `init` would find in the hook file of an agent. */
export function hookState(target: Target, text: string | null): HookState {
  if (text === null || text.trim() === "") return "missing"
  const after = hookFile(target, text)
  if (after === text) return "ready"
  if (after === null) return "conflict"
  const own = target.kind === "file" || removeHooks(text, [], target).state !== "absent"
  return own ? "outdated" : "missing"
}

function hasKey(text: string, path: (string | number)[]): boolean {
  let value: unknown = parseSettings(text)
  for (const key of path) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return false
    value = (value as Record<string | number, unknown>)[key]
  }
  return true
}

/** Remove exact entries. Containers disappear only when `init` created them. */
export function removeHooks(text: string, created: string[], target: Entries = CLAUDE): Removal {
  if (parseSettings(text) === null) return { text, state: mentions(text) ? "conflict" : "absent" }
  let next = text
  let state: Removal["state"] = "absent"
  const drop = (path: (string | number)[]) =>
    (next = applyEdits(next, modify(next, path, undefined, formatOf(next))))
  for (const event of Object.keys(target.events)) {
    const entries = entriesOf(next, target, event) ?? []
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index]
      if (isOwn(target, event, entry) || wasOwn(target, event, entry)) {
        const whole = entriesOf(next, target, event)!.length === 1 && created.includes(event)
        drop(whole ? pathOf(target, event) : pathOf(target, event, index))
        if (state === "absent") state = "removed"
      } else if (mentions(entry)) state = "conflict"
    }
  }
  const { container } = target
  const isEmpty = (value: unknown) =>
    typeof value === "object" && value !== null && Object.keys(value).length === 0
  if (container !== null && created.includes(container))
    if (isEmpty(parseSettings(next)?.[container])) drop([container])
  // A key such as the version of the format stays as long as anything else is in the file.
  const rest = Object.entries(parseSettings(next) ?? {})
  if (rest.every(([key, value]) => created.includes(key) && same(value, target.required?.[key])))
    for (const [key] of rest) drop([key])
  return { text: next, state }
}

/** Keys that `addHooks` would have to create in this file. */
export function missingHookKeys(text: string, target: Entries = CLAUDE): string[] {
  return [
    ...Object.keys(target.required ?? {}).filter((key) => !hasKey(text, [key])),
    ...(target.container === null || hasKey(text, [target.container]) ? [] : [target.container]),
    ...Object.keys(target.events).filter((event) => !hasKey(text, pathOf(target, event))),
  ]
}

export function setDevScript(text: string, command: string): string {
  return applyEdits(text, modify(text, ["scripts", "dev"], command, formatOf(text)))
}

export const isEmptyObject = (text: string) =>
  text.trim() === "" || (parseTree(text)?.type === "object" && !parseTree(text)?.children?.length)
