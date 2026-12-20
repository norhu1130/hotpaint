export type Phase = "prepare" | "complete" | "failed"

export type EventV1 = {
  v: 1
  run: string
  session: string
  op: string
  phase: Phase
  agent: "claude"
  tool: "Edit" | "Write" | "Bash"
  fileKey: string
  at: number
  oldTextHint?: string
  /** How long a command ran before this event. Its edit can be that old. */
  spanMs?: number
}

/** Bridge to tab. */
export type ServerMessage = { type: "hello"; run: string } | { type: "event"; event: EventV1 }

/** Tab to bridge. The bridge forwards events only to the most recently active visible tab. */
export type ClientMessage = { type: "active"; visible: boolean }

export const MAX_EVENT_BYTES = 8 * 1024
export const MAX_HINT_LENGTH = 200
export const MAX_SPAN = 30_000

const KEY = /^[A-Za-z0-9_-]{1,64}$/
const PHASES = new Set<unknown>(["prepare", "complete", "failed"])
const TOOLS = new Set<unknown>(["Edit", "Write", "Bash"])
const FIELDS = new Set([
  "v",
  "run",
  "session",
  "op",
  "phase",
  "agent",
  "tool",
  "fileKey",
  "at",
  "oldTextHint",
  "spanMs",
])

const isKey = (value: unknown): value is string => typeof value === "string" && KEY.test(value)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Strict validation: unknown fields are rejected so that source text can never ride along. */
export function parseEvent(value: unknown): EventV1 | null {
  if (!isRecord(value)) return null
  if (Object.keys(value).some((key) => !FIELDS.has(key))) return null
  const { v, run, session, op, phase, agent, tool, fileKey, at, oldTextHint, spanMs } = value
  if (v !== 1 || agent !== "claude" || !PHASES.has(phase) || !TOOLS.has(tool)) return null
  if (!isKey(run) || !isKey(session) || !isKey(op) || !isKey(fileKey)) return null
  if (typeof at !== "number" || !Number.isFinite(at) || at < 0) return null
  if (oldTextHint !== undefined) {
    if (typeof oldTextHint !== "string") return null
    if (oldTextHint.length === 0 || oldTextHint.length > MAX_HINT_LENGTH) return null
  }
  if (spanMs !== undefined) {
    if (tool !== "Bash" || !Number.isInteger(spanMs)) return null
    if ((spanMs as number) < 0 || (spanMs as number) > MAX_SPAN) return null
  }
  return value as EventV1
}

export function parseServerMessage(data: unknown): ServerMessage | null {
  const value = parseJson(data)
  if (!isRecord(value)) return null
  if (value.type === "hello" && isKey(value.run)) return { type: "hello", run: value.run }
  if (value.type === "event") {
    const event = parseEvent(value.event)
    return event && { type: "event", event }
  }
  return null
}

export function parseClientMessage(data: unknown): ClientMessage | null {
  const value = parseJson(data)
  if (!isRecord(value) || value.type !== "active" || typeof value.visible !== "boolean") return null
  return { type: "active", visible: value.visible }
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
