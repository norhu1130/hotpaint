# Event protocol v2

v1 paired hook events with page changes by time. It failed whenever a session did not behave as assumed: an edit made by a long shell command, a hidden tab, a tab that reloaded. v2 starts from the one step every edit passes through, the change of a file on disk, and uses hooks only to tell whose change it is.

## Three questions, three sources

| Question          | Source                                                                                                                                                | Where                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| What changed      | The bridge watches the UI files of the project, and of the packages it uses from its own workspace, and compares each new version with the one before | `src/server/watch.ts`, `src/server/packages.ts`, `src/server/tokens.ts` |
| Who changed it    | Hooks report when a tool of an agent begins and ends. A change that falls into a run of a tool is made by that agent                                  | `src/hooks/reduce.ts`, `src/server/owners.ts`                           |
| Where on the page | The page compares what was rewritten in the DOM with what changed in the source                                                                       | `src/runtime/edits.ts`, `src/runtime/rules.ts`                          |

A file change reaches the page before the page changes. Measured in the playground: the watcher reports after 11 to 12 ms, the DOM follows after 50 to 145 ms.

## Agents

One hook binary serves every agent. Its first argument names the agent. `src/cli/agents.ts` holds the files and entries, `src/hooks/reduce.ts` reads the payloads.

| Agent       | Begin, end, failure, end of turn                      | Session and call                 | Path of the file                          |
| ----------- | ----------------------------------------------------- | -------------------------------- | ----------------------------------------- |
| claude      | PreToolUse, PostToolUse, PostToolUseFailure, Stop     | `session_id`, `tool_use_id`      | `file_path`, `notebook_path`              |
| codex       | PreToolUse, PostToolUse, none, Stop                   | `session_id`, `tool_use_id`      | From the patch, when it is about one file |
| cursor      | preToolUse, postToolUse, postToolUseFailure, stop     | `conversation_id`, `tool_use_id` | `file_path`                               |
| gemini      | BeforeTool, AfterTool, none, AfterAgent               | `session_id`, no call id         | `file_path`                               |
| antigravity | PreToolUse, PostToolUse, none, Stop                   | `conversationId`, `toolCall.id`  | `toolCall.args.Path`                      |
| copilot     | PreToolUse, PostToolUse, PostToolUseFailure, Stop     | `session_id`, no call id         | `path`                                    |
| devin       | PreToolUse, PostToolUse, none, Stop                   | `session_id`, no call id         | Not documented, several names are tried   |
| opencode    | Plugin: execute.before, execute.after, session events | `sessionID`, `id`                | `path`, `filePath`                        |

- Without a call id, the same tool with the same input in the same session is the same call.
- Gemini and Antigravity read an answer and get `{}`. All others get no output. The exit status is always 0.
- Cursor, Copilot and Devin can also run the hooks of Claude Code. The binary then recognizes them by `cursor_version`, `DEVIN_PROJECT_DIR` or the missing `tool_use_id`, and never reports their edits as Claude's.
- `hotpaint run -- <agent>` reports the phase `prepare` of the tool `hotpaint-run` every 2 s until the agent ends. The bridge drops it 10 s after the last report.
- If tools of several agents explain a change, the one that names the file wins, then the one that began last.

## Claude Code adapter

`init` merges four entries into `.claude/settings.local.json`: PreToolUse, PostToolUse and PostToolUseFailure with the matcher below, and Stop without one.

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "^(?!(Read|Glob|Grep|WebFetch|WebSearch|TodoWrite|ToolSearch)$)",
        "hooks": [
          {
            "type": "command",
            "command": "node -e \"try{require(require.resolve('hotpaint/hook',{paths:[process.env.CLAUDE_PROJECT_DIR||process.cwd()]}))}catch{}\" claude"
          }
        ]
      }
    ]
  }
}
```

Any tool can write a file: Edit, Write, a shell command, a subagent, an MCP server. So every tool is reported, except the ones known to read only. The hook does not look at commands and does not try to find file names in them.

Hooks run in the session's current directory, which can change, so the command starts from the project root. It looks the package up from there, because a workspace may keep it in a folder further up. Without the package it does nothing. At the top of a repository the command lists the folders of its apps, as in `['apps/web'].map(app=>(…)+'/'+app)`, and tries each. Never register global hooks. Use a short local request deadline, silent success on a missing bridge and no output that affects the agent.

PreToolUse is waited for: Claude Code starts the tool when the hook has ended. The bridge then knows that a tool runs before that tool can write a file, so the owner of a change is known the moment the change is noticed, and the cue can start in the frame in which the page changes. The hook takes about 30 ms and gives up after 1500 ms at most. The other three entries carry `"async": true`: the end of a tool need not wait.

The hook reduces the payload to this and drops everything else. Commands, contents, prompts, tool output and paths never leave the hook process.

```ts
type HookV2 = {
  v: 2
  run: string
  session: string // alias
  op: string // alias of tool_use_id
  phase: "prepare" | "complete" | "failed" | "idle"
  agent: string // "claude", "codex", ... Letters, digits, dot, dash, underscore, up to 24. Never "user"
  tool: string // name only
  file?: string // alias of the one file an Edit, Write or NotebookEdit names
  at: number // start of the hook process, Unix ms
  spanMs?: number // duration_ms of the tool, when reported
  sub?: true // a tool of a subagent, or a turn after which subagents go on
}
```

A tool that names a file is reported only when that file is a UI file and no dependency. It may be outside of the project, in a shared package. The hook does not know which of those are watched, so the bridge decides: an identifier that fits no watched file has no effect. `idle` comes from the Stop hook and closes every tool the session left open, because a denied or interrupted tool never reports its end. The tools of subagents (`agent_id`) stay open when `background_tasks` of the Stop hook of Claude Code lists a subagent, a teammate or a workflow.

## Ownership

Recorded sessions show that the hooks of an Edit arrive about 20 ms after the file was written. Ownership is therefore decided a little after the change, not before it.

| Situation                                                                                                                        | Owner                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| The change falls between the beginning and the end of a tool, with 400 ms of slack. A tool that names a file owns only that file | Claude                                                                                                               |
| A tool has begun and not ended                                                                                                   | Claude, at once. This is how the edit of a long shell command is shown when it happens and not when the command ends |
| Only the end of a tool is known                                                                                                  | Its beginning is taken from `spanMs`. Without it, a tool that names a file is taken to have run for 3 s              |
| The same file changes again within 2 s of a change of Claude                                                                     | Claude. Formatters and save hooks                                                                                    |
| Nothing claims the change within 600 ms                                                                                          | The developer                                                                                                        |
| A tool never ends                                                                                                                | It stops owning changes at the next Stop, or after 10 minutes                                                        |

## Transport

- Hook to bridge: POST /v1/events with JSON and a private bearer capability read from discovery. The hook waits up to 1200 ms for the answer, as a dev server that compiles is slow. A server that starts removes the discovery records of servers that no longer run, when their folder is gone or the record is older than a day, because every hook reads all records. At most 8 KiB. 202 when accepted. Unknown fields, a wrong run and a missing capability are rejected. Nothing is persisted.
- Bridge to tab: WebSocket /v1/live with the public run ID. Allowed origin and current run are checked. No wildcard CORS. With Vite the same socket is also at `<base>@hotpaint/live` on the dev server, so a content security policy that lets Vite in lets Hotpaint in too. The page tries that address as it loaded the client from, then on `localhost` with the port of Vite, then the bridge itself. Allowed origins: with Next.js, `localhost` and `127.0.0.1` on the port of the app. With Vite, any port of `localhost`, `*.localhost`, `127.0.0.1` and `[::1]`, because a backend can serve the page, and what `server.cors.origin` and `server.allowedHosts` name. `cors: true` and `*` name nothing. Every connected tab receives every change.
- Liveness: GET /v1/health?run=<run> answers 204 for the current run and 404 otherwise, with an empty body. The run and the page origin are not secrets on the local machine, so the tab side is not authenticated against local programs.
- Status, for `hotpaint doctor`: GET /v1/status with the same bearer capability as the hooks answers `{"tabs": 1, "agents": {"codex": 1766443200000}}`: the number of connected pages, and by agent when one of its hooks last reported. Reports of `hotpaint run` do not count. At most 32 agents.

```ts
type Notice = {
  seq: number
  at: number
  owner: string | null // the agent, or "user"; null while the bridge still waits for a hook
  kind: "markup" | "style"
  removed: string[] // fingerprints
  added: string[]
}
type ServerMessage =
  | { type: "hello"; run: string; salt: string; seq: number }
  | { type: "change"; notice: Notice; replayed: boolean }
  | { type: "owner"; seq: number; owner: string } // can come a second time, see Journal
type ClientMessage = { type: "since"; seq: number }
```

### Fingerprints

The bridge keeps the contents of the UI files in memory, at most 8 MiB a file and 64 MiB in all. In a long file only the lines from the first to the last difference are compared. From each change it takes what can appear on a page as it is: text between tags, the contents of string literals, and the words inside them, which is where class names are. What one version has more often than the other is the difference, at most 200 entries each way. A formatter that only moves text around yields no difference.

Only salted fingerprints of these entries are sent. The page fingerprints what it sees change and compares. Source text is not on the wire at all, which v1 could not say: it sent the replaced text of an Edit. A fingerprint is not secrecy. A short string can be found by trying candidates, and the page shows the same text anyway.

### Journal

The bridge keeps the last 1000 changes for 12 hours, because an agent can work for hours while nobody looks. A tab stores the number of the last change it has dealt with in `sessionStorage` and asks for what came after it when it connects. A tab that never saw a change asks from the present and gets no history. This is how a page that was reloaded by an edit, or was cut off for a while, still learns about that edit. A page that got no connection in eight attempts, which take about half a minute, tries again when its tab is shown again.

A change that no hook claims within 600 ms is the developer's. A hook says when its tool ran, so one that arrives up to 15 seconds later can still correct that, and the tab is told the owner again.

### How an edit ends

The page notes for every edit of an agent how it ended: shown, kept as a missed edit, replaced by a later edit, elsewhere, or lost. Elsewhere means that the page was compared with how it looked before and is the same. When the page may have changed and could not be compared, for example because it was loaded anew, and the edit is not found by its words or class names either, it is lost. Lost edits are counted next to the button, so that none ends without a word.

## On the page

| Sequence                                              | Action                                                                                                                                                                                                              |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Notice, then the page changes                         | Baseline at the notice. Wait up to 3500 ms for the page. Wait for the owner before showing anything                                                                                                                 |
| The owner is Claude when the page changes             | Measure in the callback of the mutation, before the browser paints, and start the cue there. The new look is never painted without its cue. What comes later, such as a stylesheet, is measured when the page rests |
| The page changes before the owner is known            | The cue starts when the page rests, about 0.15 s after the change. The trail says so                                                                                                                                |
| A change replayed to a page that was paused meanwhile | Nothing is shown. The trail says so                                                                                                                                                                                 |
| The page changes, then the notice                     | The change waits up to 1000 ms for its notice                                                                                                                                                                       |
| The page changes and no notice comes                  | Connected: ignored, with a line in the trail. Without a bridge: neutral outline                                                                                                                                     |
| Owner is the developer                                | Nothing is shown                                                                                                                                                                                                    |
| Notice and the page stays the same                    | Nothing is shown. The trail says so                                                                                                                                                                                 |
| The tab is hidden                                     | Notices are kept and the baseline stays. On return the page is compared with how it was left and the places are outlined without a replay. Edits that were on their way and cues that were cut off are kept as well |
| The page was reloaded                                 | No earlier state exists. Elements that carry a text or at least four class names in a row that the edits brought in are outlined                                                                                    |

Which changes are shown is decided by how well they are tied to the edit:

1. Explained. The element's text, or the words rewritten in it, have a fingerprint from the notice, or a style rule that changed applies to it.
2. Direct. The element itself was rewritten: its text, its class, style or source attribute, or it came or went. A rewritten wrapper that is not followed speaks for the followed elements inside it.
3. Visual. It looks different and nothing more is known.

Explained and direct changes are causes and are shown together, up to six. Changes that are only visual are consequences, such as the paragraphs a taller heading pushes down, and are shown only when there is no cause at all, and only once per edit. Every cue of an edit of Claude carries the name, except a visual one right after the user clicked or typed.

## Trail

Every decision adds one line to a list of the last 60, kept in the page: file changed and its owner, what was shown and at which level, and each reason for showing nothing. The chip shows the last lines as its tooltip. The full list is `document.querySelector("hotpaint-overlay").trail`. Nothing of it leaves the page.

A repeated failure, disconnect or malformed packet must not stop the host page.
