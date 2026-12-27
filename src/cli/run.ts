import { spawn } from "node:child_process"
import { constants } from "node:os"
import { basename } from "node:path"
import { type App, deliver, findApps } from "../hooks/deliver"
import { aliasOf } from "../server/alias"
import { RUN_TOOL } from "../server/owners"
import { isAgent } from "../shared/agents"
import type { Phase } from "../shared/protocol"
import { UserError } from "./project"

/** Often enough for an app that is started later, and for one that waits for a sign of life. */
const BEAT = 2000
/** Commands that are called something else than their agent. */
const COMMANDS: Record<string, string> = { "cursor-agent": "cursor", agy: "antigravity" }

/**
 * Run a coding agent that has no hooks. All that is known then is when it runs, so every edit
 * in that time carries its name, unless the hook of another agent claims it.
 */
export async function runAgent(
  folder: string,
  command: string[],
  as: string | undefined,
): Promise<number> {
  const [program, ...args] = command
  if (!program) throw new UserError("Usage: hotpaint run [--as <name>] -- <agent> [options]")
  const called = basename(program).replace(/\.(exe|cmd|bat)$/i, "")
  const agent = as ?? COMMANDS[called] ?? called
  if (!isAgent(agent))
    throw new UserError(`"${String(agent)}" cannot be shown as a name. Give a short one with --as.`)

  const tell = async (phase: Phase) => {
    const tellApp = ({ discovery }: App) => {
      const { run, token } = discovery
      return deliver(discovery, {
        v: 2,
        run,
        session: aliasOf(token, `run:${process.pid}`),
        op: aliasOf(token, "run"),
        phase,
        agent,
        tool: RUN_TOOL,
        at: Date.now(),
      })
    }
    await Promise.all(findApps([folder]).map(tellApp))
  }
  await tell("prepare")
  const child = spawn(program, args, {
    cwd: folder,
    stdio: "inherit",
    shell: process.platform === "win32",
  })
  const beat = setInterval(() => void tell("prepare"), BEAT)
  // The terminal sends Ctrl+C to the agent as well, and the agent decides what it means.
  process.on("SIGINT", () => {})
  for (const signal of ["SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal))
  const status = await new Promise<number>((resolve, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) =>
      reject(error.code === "ENOENT" ? new UserError(`Command not found: ${program}`) : error),
    )
    child.once("close", (code, signal) =>
      resolve(code ?? 128 + (signal ? constants.signals[signal] : 0)),
    )
  }).finally(() => clearInterval(beat))
  await tell("complete")
  return status
}
