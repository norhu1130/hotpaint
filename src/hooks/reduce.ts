import { createHmac } from "node:crypto"
import { realpathSync, statSync } from "node:fs"
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path"
import {
  MAX_HINT_LENGTH,
  MAX_SPAN,
  normalizeText,
  type EventV1,
  type Phase,
} from "../shared/protocol"

const PHASES: Record<string, Phase> = {
  PreToolUse: "prepare",
  PostToolUse: "complete",
  PostToolUseFailure: "failed",
}
const UI_EXTENSIONS = new Set([".tsx", ".jsx", ".css"])
const IGNORED_FOLDERS = new Set(["node_modules", ".next", ".git", ".hotpaint", ".claude"])

const asString = (value: unknown) => (typeof value === "string" && value !== "" ? value : null)

/** Resolve links even when the file itself does not exist yet. */
function canonical(path: string): string {
  let existing = path
  const missing: string[] = []
  for (;;) {
    try {
      return join(realpathSync(existing), ...missing)
    } catch {
      const parent = dirname(existing)
      if (parent === existing) return path
      missing.unshift(basename(existing))
      existing = parent
    }
  }
}

/** The text a person would see, only when the replaced source contains exactly one such text. */
export function textHint(source: string): string | undefined {
  let text: string
  if (/[<>]/.test(source)) {
    const regions = [...source.matchAll(/(?<!=)>([^<]*)</g)]
      .map((match) => match[1]!)
      .filter((region) => region.trim() !== "")
    if (regions.length !== 1) return undefined
    text = regions[0]!
  } else {
    text = source
    // Bare words without spaces are usually code: flex-start, #171717, primary.
    if (!/\s/.test(text.trim()) && !/^[\p{Lu}\p{Lo}]/u.test(text.trim())) return undefined
    // Utility class lists: max-w-md text-lg.
    if (/^[a-z0-9:/.!\s-]+$/.test(text) && /[a-z0-9]-[a-z0-9]/.test(text)) return undefined
    if (/[=;[\]()"`:]/.test(text)) return undefined
    // Comments, identifiers and long unbroken tokens are code or keys, not visible text.
    if (/^\s*(\/\/|\/\*|\*|#)/.test(text) || /\w_\w/.test(text)) return undefined
    if (/^\s*(const|let|var|return|import|export|function|type|interface|class)\s/.test(text))
      return undefined
    if (/[^\s]{32,}/.test(text)) return undefined
  }
  if (/[{}&]/.test(text)) return undefined
  const hint = normalizeText(text)
  return hint !== "" && hint.length <= MAX_HINT_LENGTH ? hint : undefined
}

/** Project-relative path of a UI source file, or null for anything Hotpaint must ignore. */
function uiFile(root: string, path: string): string | null {
  const inside = relative(root, canonical(path))
  if (inside === "" || isAbsolute(inside) || inside.split(sep)[0] === "..") return null
  if (inside.split(sep).some((part) => IGNORED_FOLDERS.has(part))) return null
  return UI_EXTENSIONS.has(extname(inside).toLowerCase()) ? inside : null
}

const MAX_MENTIONS = 40
const CLOCK_SLACK = 300
const DEFAULT_DURATION = 2000

/**
 * UI files that a shell command both names and changed while it ran. Needing both keeps
 * reads such as grep, and files the user saves in the meantime, from being credited to Claude.
 */
function filesChangedBy(command: string, root: string, cwd: string, since: number): string[] {
  const folders = [cwd, root]
  for (const match of command.matchAll(/\bcd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g))
    folders.push(resolve(cwd, match[1] ?? match[2] ?? match[3]!))
  const mentions = new Set<string>()
  for (const pattern of [/"([^"\n]+)"/g, /'([^'\n]+)'/g, /([^\s"'`;&|<>=,]+)/g])
    for (const match of command.matchAll(pattern))
      if (mentions.size < MAX_MENTIONS && UI_EXTENSIONS.has(extname(match[1]!).toLowerCase()))
        mentions.add(match[1]!)
  const changed = new Set<string>()
  for (const mention of mentions)
    for (const folder of folders) {
      const path = resolve(folder, mention)
      const inside = uiFile(root, path)
      const modified = inside && statSync(path, { throwIfNoEntry: false })?.mtimeMs
      if (inside && modified && modified >= since) changed.add(inside)
    }
  return [...changed].sort()
}

/** Reduce a Claude Code hook payload to aliases and one optional short hint. */
export function reduceHook(
  payload: unknown,
  context: { root: string; run: string; token: string; now: number; startedAt?: number },
): EventV1 | null {
  if (typeof payload !== "object" || payload === null) return null
  const input = payload as Record<string, unknown>
  let phase = Object.hasOwn(PHASES, String(input.hook_event_name))
    ? PHASES[String(input.hook_event_name)]
    : undefined
  const tool = input.tool_name
  const session = asString(input.session_id)
  const op = asString(input.tool_use_id)
  if (!phase || !session || !op) return null
  if (tool !== "Edit" && tool !== "Write" && tool !== "Bash") return null
  const toolInput = (input.tool_input ?? {}) as Record<string, unknown>
  const root = realpathSync(context.root)
  const cwd = asString(input.cwd) ?? root

  let file: string | null
  let spanMs: number | undefined
  if (tool === "Bash") {
    const command = asString(toolInput.command)
    if (!command || phase === "prepare") return null
    const duration = typeof input.duration_ms === "number" ? input.duration_ms : DEFAULT_DURATION
    const since = (context.startedAt ?? context.now) - duration - CLOCK_SLACK
    file = filesChangedBy(command, root, cwd, since).join("\n") || null
    spanMs = Math.min(MAX_SPAN, Math.max(0, Math.round(duration)))
    // A command can fail after its edit, for example when a final grep finds nothing.
    phase = "complete"
  } else {
    const path = asString(toolInput.file_path)
    file = path && uiFile(root, resolve(cwd, path))
  }
  if (!file) return null

  const alias = (value: string) =>
    createHmac("sha256", context.token).update(value).digest("base64url").slice(0, 16)
  // A stylesheet never holds visible text.
  const markup = extname(file).toLowerCase() !== ".css"
  const old = tool === "Edit" && markup ? asString(toolInput.old_string) : null
  const oldTextHint = old ? textHint(old) : undefined
  return {
    v: 1,
    run: context.run,
    session: alias(`session:${session}`),
    op: alias(`op:${op}`),
    phase,
    agent: "claude",
    tool,
    fileKey: alias(`file:${file}`),
    at: context.now,
    ...(oldTextHint ? { oldTextHint } : {}),
    ...(spanMs === undefined ? {} : { spanMs }),
  }
}
