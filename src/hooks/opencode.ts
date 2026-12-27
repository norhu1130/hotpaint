import { type App, deliver, findApps } from "./deliver"
import { reduceHook } from "./reduce"

/** What is read of the events of OpenCode. Everything else in them is left alone. */
type ToolEvent = {
  tool?: unknown
  sessionID?: unknown
  id?: unknown
  callID?: unknown
  input?: unknown
  args?: unknown
}
type Context = {
  location?: { directory?: string }
  tool: { hook(name: string, callback: (event: ToolEvent) => Promise<void>): unknown }
  event?: {
    subscribe(options: { signal: AbortSignal }): AsyncIterable<{
      type?: string
      data?: { sessionID?: unknown }
      properties?: { sessionID?: unknown }
    }>
  }
}

/** A plugin runs inside OpenCode, so nothing here may throw. */
async function report(folder: string | undefined, name: string, event: ToolEvent, input: unknown) {
  const now = Date.now()
  const tell = async ({ root, discovery }: App) => {
    try {
      const payload = {
        hook_event_name: name,
        session_id: event.sessionID,
        tool_use_id: event.id ?? event.callID,
        tool_name: event.tool,
        tool_input: input,
        cwd: folder ?? root,
      }
      const hook = reduceHook(payload, { ...discovery, root, now, agent: "opencode" })
      if (hook) await deliver(discovery, hook)
    } catch {
      // OpenCode goes on as if this plugin was not there, and the other apps still hear of it.
    }
  }
  // At once, because OpenCode waits for the slowest of them.
  await Promise.all(findApps([folder, process.cwd()]).map(tell))
}

/** The turn is over, or was stopped in the middle of a tool. */
const ENDS = /^session\.(idle|execution\.(succeeded|failed|interrupted))$/

export default {
  id: "hotpaint",
  /** OpenCode 2 */
  async setup(context: Context) {
    const folder = context.location?.directory
    await context.tool.hook("execute.before", (event) =>
      report(folder, "PreToolUse", event, event.input),
    )
    await context.tool.hook("execute.after", (event) =>
      report(folder, "PostToolUse", event, event.input),
    )
    const stop = new AbortController()
    void (async () => {
      try {
        for await (const event of context.event?.subscribe({ signal: stop.signal }) ?? [])
          if (ENDS.test(event.type ?? "")) {
            const { sessionID } = event.data ?? event.properties ?? {}
            await report(folder, "Stop", { sessionID }, undefined)
          }
      } catch {
        // Without the end of a turn, a tool that was stopped counts as running for a while.
      }
    })()
    return () => stop.abort()
  },
  /** OpenCode 1 */
  async server(context: { directory?: string }) {
    const folder = context.directory
    return {
      "tool.execute.before": (event: ToolEvent, output: { args?: unknown }) =>
        report(folder, "PreToolUse", event, output.args),
      "tool.execute.after": (event: ToolEvent) => report(folder, "PostToolUse", event, event.args),
      event: async ({ event }: { event: { type?: string; properties?: ToolEvent } }) => {
        if (event.type === "session.idle")
          await report(folder, "Stop", { sessionID: event.properties?.sessionID }, undefined)
      },
    }
  },
}
