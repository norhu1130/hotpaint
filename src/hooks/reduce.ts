import { createHmac } from "node:crypto"
import { realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { MAX_SPAN, type HookV2, type Phase } from "../shared/protocol"
import { IGNORED_FOLDERS, kindOf } from "../server/watch"

const PHASES = new Map<string, Phase>([
  ["PreToolUse", "prepare"],
  ["PostToolUse", "complete"],
  ["PostToolUseFailure", "failed"],
  ["Stop", "idle"],
])
/** Tools that cannot write a file. The installed matcher skips them too. */
export const READ_ONLY = [
  "Read",
  "Glob",
  "Grep",
  "WebFetch",
  "WebSearch",
  "TodoWrite",
  "ToolSearch",
]

/** The same on both sides: the hook names a file this way and the bridge its own changes. */
export const fileAlias = (token: string, file: string) =>
  createHmac("sha256", token).update(`file:${file}`).digest("base64url").slice(0, 16)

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

/** Project-relative path of a UI source file, or null for anything Hotpaint must ignore. */
function uiFile(root: string, path: string): string | null {
  const inside = relative(root, canonical(path))
  if (inside === "" || isAbsolute(inside) || inside.split(sep)[0] === "..") return null
  if (inside.split(sep).some((part) => IGNORED_FOLDERS.has(part))) return null
  return kindOf(inside) ? inside.split(sep).join("/") : null
}

/**
 * Reduce a Claude Code hook payload to what the bridge needs to tell whose a file change is:
 * that a tool began or ended, when, and which one file it writes if it names one. Commands,
 * contents and prompts are dropped here.
 */
export function reduceHook(
  payload: unknown,
  context: { root: string; run: string; token: string; now: number },
): HookV2 | null {
  if (typeof payload !== "object" || payload === null) return null
  const input = payload as Record<string, unknown>
  const phase = PHASES.get(asString(input.hook_event_name) ?? "")
  const session = asString(input.session_id)
  // The end of a turn has no tool. It closes whatever the session left open.
  const tool = phase === "idle" ? "Stop" : asString(input.tool_name)
  const op = phase === "idle" ? "turn" : asString(input.tool_use_id)
  if (!phase || !session || !op || !tool) return null
  if (READ_ONLY.includes(tool) || !/^[\w.:-]{1,64}$/.test(tool)) return null
  const toolInput = (input.tool_input ?? {}) as Record<string, unknown>
  const root = realpathSync(context.root)
  const cwd = asString(input.cwd) ?? root

  // A tool with a file path writes that file and nothing else.
  const path = asString(toolInput.file_path) ?? asString(toolInput.notebook_path)
  const file = path ? uiFile(root, resolve(cwd, path)) : undefined
  if (file === null) return null

  const alias = (value: string) =>
    createHmac("sha256", context.token).update(value).digest("base64url").slice(0, 16)
  const duration = input.duration_ms
  const spanMs =
    typeof duration === "number" && duration >= 0
      ? Math.min(MAX_SPAN, Math.round(duration))
      : undefined
  return {
    v: 2,
    run: context.run,
    session: alias(`session:${session}`),
    op: alias(`op:${op}`),
    phase,
    agent: "claude",
    tool,
    ...(file ? { file: fileAlias(context.token, file) } : {}),
    at: context.now,
    ...(spanMs === undefined ? {} : { spanMs }),
  }
}
