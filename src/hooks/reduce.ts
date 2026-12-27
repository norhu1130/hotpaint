import { realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { aliasOf, fileAlias } from "../server/alias"
import { isHidden, kindOf } from "../server/files"
import { isAgent } from "../shared/agents"
import { MAX_SPAN, type HookV2, type Phase } from "../shared/protocol"

/** Names of the same moments in different agents. */
const PHASES = new Map<string, Phase>([
  ["PreToolUse", "prepare"],
  ["PostToolUse", "complete"],
  ["PostToolUseFailure", "failed"],
  ["Stop", "idle"],
  // Cursor
  ["preToolUse", "prepare"],
  ["postToolUse", "complete"],
  ["postToolUseFailure", "failed"],
  ["stop", "idle"],
  // Gemini
  ["BeforeTool", "prepare"],
  ["AfterTool", "complete"],
  ["AfterAgent", "idle"],
])
/** Tools of Claude Code that cannot write a file. The installed matcher skips them too. */
export const READ_ONLY = [
  "Read",
  "Glob",
  "Grep",
  "WebFetch",
  "WebSearch",
  "TodoWrite",
  "ToolSearch",
]
/**
 * Tools that write nothing themselves, whatever the matcher says. Some of them wait for the
 * user or for a subagent, whose own tools report for themselves. Counted as writing, they would
 * claim everything the user saves in the meantime.
 */
const READS = new Set([
  ...READ_ONLY,
  "Agent",
  "Task",
  "AskUserQuestion",
  "EnterPlanMode",
  "ExitPlanMode",
  "Monitor",
  "SendMessage",
  "Skill",
  "TaskCreate",
  "TaskGet",
  "TaskList",
  "TaskOutput",
  "TaskStop",
  "TaskUpdate",
  "read",
  "view",
  "glob",
  "grep",
  "list",
  "ls",
  "webfetch",
  "websearch",
  "web_fetch",
  "todowrite",
  "read_file",
  "read_many_files",
  "list_directory",
  "search_file_content",
  "google_web_search",
  "ask_user",
])
/** Where tools keep the path of the one file they write. */
const FILE_PATHS = ["file_path", "notebook_path"]
/** The same in the tools of an agent itself. In an MCP tool these can be any path. */
const PATHS = [...FILE_PATHS, "filePath", "path", "Path", "target_file"]

const asString = (value: unknown) => (typeof value === "string" && value !== "" ? value : null)

/**
 * Resolve links even when the file itself does not exist yet. The native function also gives
 * names as they are on disk, where the system takes `~/documents` for `~/Documents`.
 */
function canonical(path: string): string {
  let existing = path
  const missing: string[] = []
  for (;;) {
    try {
      return join(realpathSync.native(existing), ...missing)
    } catch {
      const parent = dirname(existing)
      if (parent === existing) return path
      missing.unshift(basename(existing))
      existing = parent
    }
  }
}

/**
 * Path of a UI source file from the project, or null for anything Hotpaint must ignore. It may
 * be in a shared package next to the project. The bridge knows which of those it watches.
 */
function uiFile(root: string, path: string): string | null {
  const inside = relative(root, canonical(path))
  // Another drive.
  if (isAbsolute(inside)) return null
  const file = inside.split(sep).join("/")
  return kindOf(file) && !isHidden(file) ? file : null
}

const asRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value === "string")
    try {
      return asRecord(JSON.parse(value))
    } catch {
      return {}
    }
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

/** The file of a patch that is about one file. A patch of several names none. */
function patchedFile(tool: string, input: Record<string, unknown>): string | undefined {
  if (!/patch/i.test(tool)) return undefined
  const files = new Set<string>()
  for (const value of Object.values(input))
    if (typeof value === "string")
      for (const match of value.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm))
        files.add(match[1]!.trim())
  const [first, second] = files
  return second === undefined ? first : undefined
}

/**
 * Several agents also run the hooks they find in the settings of Claude Code. Their edits
 * must not carry its name. Null when it cannot be told whose hook this is.
 */
function agentOf(
  declared: string,
  input: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
): string | null {
  if (declared !== "claude") return declared
  if (input.cursor_version !== undefined) return "cursor"
  if (env.DEVIN_PROJECT_DIR) return "devin"
  const about = PHASES.get(asString(input.hook_event_name) ?? "")
  return about !== "idle" && !asString(input.tool_use_id) ? null : declared
}

/** What goes on in the background of Claude Code and writes files with tools of its own. */
const WORKERS = new Set(["subagent", "teammate", "workflow"])

/** Of a tool: it runs in a subagent. Of the end of a turn: subagents are still at work. */
function isOfSubagent(phase: Phase, { agent_id, background_tasks }: Record<string, unknown>) {
  if (phase !== "idle") return asString(agent_id) !== null
  return (
    Array.isArray(background_tasks) &&
    background_tasks.some((task) => WORKERS.has(asString(asRecord(task).type) ?? ""))
  )
}

/**
 * Reduce the hook payload of a coding agent to what the bridge needs to tell whose a file
 * change is: that a tool began or ended, when, and which one file it writes if it names one.
 * Commands, contents and prompts are dropped here.
 */
export function reduceHook(
  payload: unknown,
  context: {
    root: string
    run: string
    token: string
    now: number
    agent?: string
    env?: NodeJS.ProcessEnv
  },
): HookV2 | null {
  if (typeof payload !== "object" || payload === null) return null
  const input = payload as Record<string, unknown>
  const agent = agentOf(context.agent ?? "claude", input, context.env ?? {})
  if (!isAgent(agent)) return null
  // Antigravity keeps what is about the tool in an object of its own.
  const call = asRecord(input.toolCall)
  const phase = PHASES.get(asString(input.hook_event_name) ?? asString(input.hookEventName) ?? "")
  const session =
    asString(input.session_id) ?? asString(input.conversation_id) ?? asString(input.conversationId)
  // The end of a turn has no tool. It closes whatever the session left open.
  const tool = phase === "idle" ? "Stop" : (asString(input.tool_name) ?? asString(call.name))
  if (!phase || !session || !tool) return null
  if (READS.has(tool) || !/^[\w.:-]{1,64}$/.test(tool)) return null
  const toolInput = asRecord(input.tool_input ?? call.args)
  // Some agents give a call no name. The same tool with the same input is the same call.
  const op =
    phase === "idle"
      ? "turn"
      : (asString(input.tool_use_id) ??
        asString(call.id) ??
        `${tool}:${JSON.stringify(input.tool_input ?? call.args ?? null)}`)
  const root = realpathSync.native(context.root)
  const cwd = asString(input.cwd) ?? root

  // A tool with a file path writes that file and nothing else.
  const known = tool.startsWith("mcp") ? FILE_PATHS : PATHS
  const path =
    known.map((name) => asString(toolInput[name])).find((value) => value !== null) ??
    patchedFile(tool, toolInput)
  const file = path ? uiFile(root, resolve(cwd, path)) : undefined
  if (file === null) return null

  const alias = (value: string) => aliasOf(context.token, value)
  const duration = input.duration_ms ?? input.duration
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
    agent,
    tool,
    ...(file ? { file: fileAlias(context.token, file) } : {}),
    at: context.now,
    ...(spanMs === undefined ? {} : { spanMs }),
    ...(isOfSubagent(phase, input) ? { sub: true } : {}),
  }
}
