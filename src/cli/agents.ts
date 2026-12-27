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
 * a folder further up. At the top of a repository, where it may not be installed, it is looked
 * up from the apps below. Without it, as before the install, the hook does nothing.
 */
const command = (id: string, apps: string[], from = "process.cwd()") => {
  const paths =
    apps.length === 0
      ? `[${from}]`
      : `[${apps.map((app) => `'${app}'`).join()}].map(app=>(${from})+'/'+app)`
  return `node -e "try{require(require.resolve('hotpaint/hook',{paths:${paths}}))}catch{}" ${id}`
}

const FORMER_COMMAND = 'node "$CLAUDE_PROJECT_DIR/node_modules/hotpaint/dist/hook.cjs"'

export const hookEntry = (event: string, apps: string[] = []) => ({
  // The end of a turn is not about a tool and takes no matcher.
  ...(event === "Stop" ? {} : { matcher: HOOK_MATCHER }),
  hooks: [
    {
      type: "command",
      // Hooks run in the current folder of the session, which can change.
      command: command("claude", apps, "process.env.CLAUDE_PROJECT_DIR||process.cwd()"),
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
const nested = (id: string, apps: string[], extra: Entry) => ({
  hooks: [{ type: "command", command: command(id, apps), ...extra }],
})

/** For OpenCode, which loads plugins and has no hook commands. */
const pluginFor = (
  apps: string[],
) => `// Added by Hotpaint. Tells the running app which file changes are made by OpenCode.
import { createRequire } from "node:module"

let plugin = { id: "hotpaint", setup() {}, server: async () => ({}) }
${
  apps.length === 0
    ? `try {
  plugin = createRequire(import.meta.url)("hotpaint/opencode")
} catch {
  // Not installed yet. OpenCode works as before.
}`
    : `for (const app of [${apps.map((app) => `'${app}'`).join()}])
  try {
    plugin = createRequire(new URL("../../" + app + "/package.json", import.meta.url))("hotpaint/opencode")
    break
  } catch {
    // Not installed there. Without any, OpenCode works as before.
  }`
}
export default plugin
`

const copilotFor = (apps: string[]) =>
  `${JSON.stringify(
    {
      version: 1,
      // A list for each event. Copilot skips the whole file, without a word, when one is not.
      hooks: each(
        ["PreToolUse", "PostToolUse", "PostToolUseFailure", "Stop"],
        [
          {
            type: "command",
            // Copilot refuses the tool when a hook fails, so this one never does.
            bash: `${command("copilot", apps)} || true`,
            powershell: `${command("copilot", apps)}; exit 0`,
            timeoutSec: 5,
          },
        ],
      ),
    },
    null,
    2,
  )}\n`

const claudeFor = (apps: string[]) =>
  ({
    id: "claude",
    file: ".claude/settings.local.json",
    home: [".claude"],
    kind: "entries",
    container: "hooks",
    events: Object.fromEntries(HOOK_EVENTS.map((event) => [event, hookEntry(event, apps)])),
    former: formerEntries,
  }) satisfies Target

/** The agents, with hooks that look for the package in these folders, or in their own. */
export const targetsFor = (apps: string[]): Target[] => [
  claudeFor(apps),
  {
    id: "codex",
    file: ".codex/hooks.json",
    note: "Codex runs new hooks only after you trust them: open /hooks in Codex once.",
    home: [".codex"],
    kind: "entries",
    container: "hooks",
    events: each(["PreToolUse", "PostToolUse", "Stop"], nested("codex", apps, { timeout: 5 })),
  },
  {
    id: "cursor",
    file: ".cursor/hooks.json",
    note: "Cursor runs project hooks only in a workspace that you trust.",
    home: [".cursor"],
    kind: "entries",
    container: "hooks",
    events: each(["preToolUse", "postToolUse", "postToolUseFailure", "stop"], {
      command: command("cursor", apps),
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
      nested("gemini", apps, { name: "hotpaint", timeout: 5000 }),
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
        ...nested("antigravity", apps, { timeout: 5 }),
      }),
      // Events that are not about a tool take the command directly.
      Stop: { type: "command", command: command("antigravity", apps), timeout: 5 },
    },
  },
  {
    id: "copilot",
    file: ".github/hooks/hotpaint.json",
    note: "Copilot runs hooks of a repository only in a folder that you trust.",
    home: [".copilot"],
    kind: "file",
    text: copilotFor(apps),
  },
  {
    id: "devin",
    file: ".devin/hooks.v1.json",
    note: "Devin and Windsurf run project hooks only outside of Restricted Mode.",
    home: [".devin", ".config/devin", ".windsurf", ".codeium/windsurf"],
    kind: "entries",
    container: null,
    events: each(["PreToolUse", "PostToolUse", "Stop"], nested("devin", apps, { timeout: 5 })),
  },
  {
    id: "opencode",
    file: ".opencode/plugins/hotpaint.js",
    home: [".config/opencode", ".opencode"],
    kind: "file",
    text: pluginFor(apps),
  },
]

export const CLAUDE = claudeFor([])
export const TARGETS = targetsFor([])

/** The list of apps in the hooks at the top of a repository. */
const APPS = /\[('[^'\]]+'(?:,'[^'\]]+')*)\](?=\.map\(app=>|\)\n)/

export function appsIn(text: string): string[] {
  const list = APPS.exec(text)?.[1]
  return list ? list.slice(1, -1).split("','") : []
}

const withoutApps = (text: string) =>
  text
    .replaceAll(new RegExp(APPS, "g"), "[]")
    .replaceAll(/\[\]\.map\(app=>\((.+?)\)\+'\/'\+app\)/g, "[$1]")

/** The plugin for OpenCode is another program when it looks into folders. */
const isPlugin = (text: string) => text === pluginFor(appsIn(text))

/** Whether two texts of Hotpaint differ at most in the folders they look into. */
export const sameButApps = (a: string, b: string) =>
  withoutApps(a) === withoutApps(b) || (isPlugin(a) && isPlugin(b))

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
