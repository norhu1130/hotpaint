import { isAgent } from "./agents"

/** idle: the session finished its turn, so no tool of it is running any more. */
export type Phase = "prepare" | "complete" | "failed" | "idle"

/** What a hook tells the bridge. It stays on this machine and never reaches the page. */
export type HookV2 = {
  v: 2
  run: string
  session: string
  op: string
  phase: Phase
  /** Which coding agent runs the tool. */
  agent: string
  /** Name of the tool, to be shown in the trail. */
  tool: string
  /** Alias of the one file the tool writes, when it names one. Never the path itself. */
  file?: string
  /** When the hook process started, in Unix milliseconds. */
  at: number
  /** How long the tool ran, when the agent reports it. */
  spanMs?: number
  /** The tool is one of a subagent. With `idle`: subagents go on after this turn. */
  sub?: true
}

/** The agent that made a change, or `user` for the developer. */
export type Owner = string

export const isAgentOwner = (owner: Owner | null): owner is string =>
  owner !== null && owner !== "user"

/**
 * A UI file changed on disk. `removed` and `added` are fingerprints of the visible texts and
 * class names that left and entered the file. Source text itself is never sent.
 */
export type Notice = {
  seq: number
  at: number
  /** null while the bridge still waits for a hook that may claim the change. */
  owner: Owner | null
  kind: "markup" | "style"
  removed: string[]
  added: string[]
}

/** Bridge to tab. */
export type ServerMessage =
  | { type: "hello"; run: string; salt: string; seq: number }
  | { type: "change"; notice: Notice; replayed: boolean }
  | { type: "owner"; seq: number; owner: Owner }

/** Tab to bridge: the last change this page has seen, to receive what came after it. */
export type ClientMessage = { type: "since"; seq: number }

export const MAX_EVENT_BYTES = 8 * 1024
export const MAX_SPAN = 10 * 60_000
export const MAX_TOKENS = 200

const KEY = /^[A-Za-z0-9_-]{1,64}$/
const PHASES = new Set<unknown>(["prepare", "complete", "failed", "idle"])
const HOOK_FIELDS = new Set([
  "v",
  "run",
  "session",
  "op",
  "phase",
  "agent",
  "tool",
  "file",
  "at",
  "spanMs",
  "sub",
])

const isKey = (value: unknown): value is string => typeof value === "string" && KEY.test(value)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0

/** Strict validation: unknown fields are rejected so that nothing else can ride along. */
export function parseHook(value: unknown): HookV2 | null {
  if (!isRecord(value)) return null
  if (Object.keys(value).some((key) => !HOOK_FIELDS.has(key))) return null
  const { v, run, session, op, phase, agent, tool, file, at, spanMs, sub } = value
  if (v !== 2 || !isAgent(agent) || !PHASES.has(phase)) return null
  if (!isKey(run) || !isKey(session) || !isKey(op)) return null
  if (typeof tool !== "string" || !/^[\w.:-]{1,64}$/.test(tool)) return null
  if (typeof at !== "number" || !Number.isFinite(at) || at < 0) return null
  if (file !== undefined && !isKey(file)) return null
  if (sub !== undefined && sub !== true) return null
  if (spanMs !== undefined && (!isCount(spanMs) || spanMs > MAX_SPAN)) return null
  return value as HookV2
}

const isOwner = (value: unknown): value is Owner => value === "user" || isAgent(value)
const isTokens = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= MAX_TOKENS && value.every(isKey)

function parseNotice(value: unknown): Notice | null {
  if (!isRecord(value)) return null
  const { seq, at, owner, kind, removed, added } = value
  if (!isCount(seq) || typeof at !== "number" || !Number.isFinite(at)) return null
  if (owner !== null && !isOwner(owner)) return null
  if (kind !== "markup" && kind !== "style") return null
  if (!isTokens(removed) || !isTokens(added)) return null
  return { seq, at, owner, kind, removed, added }
}

export function parseServerMessage(data: unknown): ServerMessage | null {
  const value = parseJson(data)
  if (!isRecord(value)) return null
  if (value.type === "hello" && isKey(value.run) && isKey(value.salt) && isCount(value.seq))
    return { type: "hello", run: value.run, salt: value.salt, seq: value.seq }
  if (value.type === "change") {
    const notice = parseNotice(value.notice)
    return notice && { type: "change", notice, replayed: value.replayed === true }
  }
  if (value.type === "owner" && isCount(value.seq) && isOwner(value.owner))
    return { type: "owner", seq: value.seq, owner: value.owner }
  return null
}

export function parseClientMessage(data: unknown): ClientMessage | null {
  const value = parseJson(data)
  if (!isRecord(value) || value.type !== "since" || !isCount(value.seq)) return null
  return { type: "since", seq: value.seq }
}

function parseJson(data: unknown): unknown {
  if (typeof data !== "string") return null
  try {
    return JSON.parse(data)
  } catch {
    return null
  }
}

export const normalizeText = (text: string) => text.replace(/\s+/g, " ").trim()

/**
 * A short salted fingerprint. It keeps source text off the wire. It is not secrecy: a short
 * string can be guessed by trying candidates, and the page shows the same text anyway.
 */
export function fingerprint(salt: string, text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  const input = `${salt}\n${text}`
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36)
}

/** The two kinds of thing a source change and a page change can have in common. */
export const textToken = (text: string) => `t:${normalizeText(text)}`
export const wordToken = (word: string) => `w:${word}`
