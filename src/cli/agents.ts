import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { nameOf } from "../shared/agents"

/** Any object of a hook file. Compared as a whole to recognize Hotpaint's own entries. */
type Entry = Record<string, unknown>

/** Where one coding agent looks for the hooks of a project, and what Hotpaint puts there. */
export type Target = {
  id: string
  /** Relative to the project. */
  file: string
  /** What the user has to do once before the agent runs the hooks. */
  note?: string
  /** Present in the home folder of someone who uses this agent. */
  home: string[]
} & (
  | {
      kind: "entries"
      /** Key that holds the events, or null when they are at the top of the file. */
      container: string | null
      /** The entry for each event, added next to those of the user. */
      events: Record<string, Entry>
      /** What earlier versions wrote. An upgrade replaces it. */
      former?: (event: string) => Entry[]
      /** Other keys that a file needs and gets when they are missing. */
      required?: Record<string, unknown>
    }
  /** A file that belongs to Hotpaint alone. */
  | { kind: "file"; text: string }
)

/**
 * Any tool can write a file: a shell command, a subagent, an MCP server. Only tools that are
 * known to read are left out, to save starting a process for each of them.
 */
export const HOOK_MATCHER = "^(?!(Read|Glob|Grep|WebFetch|WebSearch|TodoWrite|ToolSearch)$)"
export const HOOK_EVENTS = ["PreToolUse", "PostToolUse", "PostToolUseFailure", "Stop"] as const

/**
 * Finds the package from the folder in which the agent works, also when a workspace has it in
 * a folder further up. Without it, as before the install, the hook does nothing.
 */
const command = (id: string, from = "process.cwd()") =>
  `node -e "try{require(require.resolve('hotpaint/hook',{paths:[${from}]}))}catch{}" ${id}`

const FORMER_COMMAND = 'node "$CLAUDE_PROJECT_DIR/node_modules/hotpaint/dist/hook.cjs"'

export const hookEntry = (event: string) => ({
  // The end of a turn is not about a tool and takes no matcher.
  ...(event === "Stop" ? {} : { matcher: HOOK_MATCHER }),
  hooks: [
    {
      type: "command",
      // Hooks run in the current folder of the session, which can change.
      command: command("claude", "process.env.CLAUDE_PROJECT_DIR||process.cwd()"),
      // The beginning of a tool is waited for, so that the bridge knows whose a file change
      // is before the page shows it. That costs the tool a few hundredths of a second.
      ...(event === "PreToolUse" ? {} : { async: true }),
    },
  ],
})
const formerEntries = (event: string) => {
  const waiting = { ...hookEntry(event).hooks[0]!, command: FORMER_COMMAND }
  const detached = { ...waiting, async: true }
  return [
    { ...hookEntry(event), hooks: [waiting] },
    { ...hookEntry(event), hooks: [detached] },
    {
      matcher: event === "PreToolUse" ? "^(Edit|Write)$" : "^(Edit|Write|Bash)$",
      hooks: [detached],
    },
  ]
}

const each = <T>(events: string[], entry: T) =>
  Object.fromEntries(events.map((event) => [event, entry]))
/** The nested form that most agents took over from Claude Code. */
const nested = (id: string, extra: Entry) => ({
  hooks: [{ type: "command", command: command(id), ...extra }],
})

/** For OpenCode, which loads plugins and has no hook commands. */
const PLUGIN = `// Added by Hotpaint. Tells the running app which file changes are made by OpenCode.
import { createRequire } from "node:module"

let plugin = { id: "hotpaint", setup() {}, server: async () => ({}) }
try {
  plugin = createRequire(import.meta.url)("hotpaint/opencode")
} catch {
  // Not installed yet. OpenCode works as before.
}
export default plugin
`

const COPILOT = `${JSON.stringify(
  {
    version: 1,
    // A list for each event. Copilot skips the whole file, without a word, when one is not.
    hooks: each(
      ["PreToolUse", "PostToolUse", "PostToolUseFailure", "Stop"],
      [
        {
          type: "command",
          // Copilot refuses the tool when a hook fails, so this one never does.
          bash: `${command("copilot")} || true`,
          powershell: `${command("copilot")}; exit 0`,
          timeoutSec: 5,
        },
      ],
    ),
  },
  null,
  2,
)}\n`

export const CLAUDE = {
  id: "claude",
  file: ".claude/settings.local.json",
  home: [".claude"],
  kind: "entries",
  container: "hooks",
  events: Object.fromEntries(HOOK_EVENTS.map((event) => [event, hookEntry(event)])),
  former: formerEntries,
} satisfies Target

export const TARGETS: Target[] = [
  CLAUDE,
  {
    id: "codex",
    file: ".codex/hooks.json",
    note: "Codex runs new hooks only after you trust them: open /hooks in Codex once.",
    home: [".codex"],
    kind: "entries",
    container: "hooks",
    events: each(["PreToolUse", "PostToolUse", "Stop"], nested("codex", { timeout: 5 })),
  },
  {
    id: "cursor",
    file: ".cursor/hooks.json",
    note: "Cursor runs project hooks only in a workspace that you trust.",
    home: [".cursor"],
    kind: "entries",
    container: "hooks",
    events: each(["preToolUse", "postToolUse", "postToolUseFailure", "stop"], {
      command: command("cursor"),
      timeout: 5,
    }),
    required: { version: 1 },
  },
  {
    id: "gemini",
    file: ".gemini/settings.json",
    note: "Older versions of Gemini CLI run hooks only with tools.enableHooks set to true.",
    home: [".gemini"],
    kind: "entries",
    container: "hooks",
    events: each(
      ["BeforeTool", "AfterTool", "AfterAgent"],
      nested("gemini", { name: "hotpaint", timeout: 5000 }),
    ),
  },
  {
    id: "antigravity",
    file: ".agents/hooks.json",
    home: [".gemini/antigravity-cli", ".antigravity"],
    kind: "entries",
    container: "hotpaint",
    events: {
      ...each(["PreToolUse", "PostToolUse"], {
        matcher: "*",
        ...nested("antigravity", { timeout: 5 }),
      }),
      // Events that are not about a tool take the command directly.
      Stop: { type: "command", command: command("antigravity"), timeout: 5 },
    },
  },
  {
    id: "copilot",
    file: ".github/hooks/hotpaint.json",
    note: "Copilot runs hooks of a repository only in a folder that you trust.",
    home: [".copilot"],
    kind: "file",
    text: COPILOT,
  },
  {
    id: "devin",
    file: ".devin/hooks.v1.json",
    note: "Devin and Windsurf run project hooks only outside of Restricted Mode.",
    home: [".devin", ".config/devin", ".windsurf", ".codeium/windsurf"],
    kind: "entries",
    container: null,
    events: each(["PreToolUse", "PostToolUse", "Stop"], nested("devin", { timeout: 5 })),
  },
  {
    id: "opencode",
    file: ".opencode/plugins/hotpaint.js",
    home: [".config/opencode", ".opencode"],
    kind: "file",
    text: PLUGIN,
  },
]

/** Claude Code, and every agent that left a folder in the project or in the home folder. */
export function usedAgents(root: string, home = homedir()): Target[] {
  return TARGETS.filter(
    (target) =>
      target.id === "claude" ||
      (target.id !== "copilot" &&
        target.id !== "antigravity" &&
        existsSync(join(root, target.file.split("/")[0]!))) ||
      existsSync(join(root, target.file)) ||
      target.home.some((folder) => existsSync(join(home, folder))),
  )
}

/** Read `--agents`, or name the first word that is not an agent. */
export function pickAgents(list: string): { targets: Target[] } | { unknown: string } {
  const names = list
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)
  if (names.includes("all")) return { targets: TARGETS }
  const unknown = names.find((name) => !TARGETS.some(({ id }) => id === name))
  if (unknown !== undefined || names.length === 0) return { unknown: unknown ?? "" }
  return { targets: TARGETS.filter(({ id }) => names.includes(id)) }
}

export const titleOf = (target: Target) => nameOf(target.id)
