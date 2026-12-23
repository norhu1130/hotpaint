import { spawn } from "node:child_process"
import { constants } from "node:os"
import { stripVTControlCharacters } from "node:util"
import { startBridge, type Bridge } from "../server/bridge"
import { isLive, readDiscovery, removeDiscovery, writeDiscovery } from "../server/discovery"
import { findNext, UserError } from "./project"

const LOCAL_URL = /Local:\s+http:\/\/[^\s:/]+:(\d+)/
/** A terminal already delivers Ctrl+C to the child. Step in only if it does not react. */
const SIGNAL_GRACE = 1500

export async function dev(root: string, command: string[]): Promise<number> {
  if (command[0] !== "next" || command[1] !== "dev")
    throw new UserError("Usage: hotpaint dev -- next dev [options]")
  const next = findNext(root)
  if (!next)
    throw new UserError(
      "Next.js is not installed here. Install the packages of this project first.",
    )

  const bridge = await openBridge(root)
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.NEXT_PUBLIC_HOTPAINT_PORT
  delete env.NEXT_PUBLIC_HOTPAINT_RUN
  if (bridge) {
    env.NEXT_PUBLIC_HOTPAINT_PORT = String(bridge.port)
    env.NEXT_PUBLIC_HOTPAINT_RUN = bridge.run
  }
  // Output is piped to learn the real port. Keep the colors a terminal would get.
  if (process.stdout.isTTY && !env.NO_COLOR) env.FORCE_COLOR ??= "1"

  const child = spawn(process.execPath, [next.bin, ...command.slice(1)], {
    cwd: root,
    env,
    stdio: ["inherit", "pipe", "inherit"],
  })

  let tail = ""
  child.stdout.on("data", (chunk: Buffer) => {
    process.stdout.write(chunk)
    if (!bridge) return
    tail = (tail + stripVTControlCharacters(chunk.toString("utf8"))).slice(-2000)
    const lines = tail.split("\n")
    tail = lines.pop() ?? ""
    for (const line of lines) {
      const port = LOCAL_URL.exec(line)?.[1]
      if (port) bridge.setAppPort(Number(port))
    }
  })
  process.stdout.on("error", () => {})

  const forward = (signal: NodeJS.Signals) => {
    if (signal === "SIGINT" && process.stdin.isTTY)
      setTimeout(() => child.kill(signal), SIGNAL_GRACE).unref()
    else child.kill(signal)
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, forward)

  const status = await new Promise<number>((resolve) => {
    child.once("error", () => resolve(1))
    child.once("close", (code, signal) =>
      resolve(code ?? 128 + (signal ? constants.signals[signal] : 0)),
    )
  })
  if (bridge) {
    removeDiscovery(root, bridge.run)
    await bridge.close()
  }
  return status
}

/** A bridge problem must leave the app usable, so only a duplicate run is fatal. */
async function openBridge(root: string): Promise<Bridge | null> {
  let bridge: Bridge | null = null
  try {
    bridge = await startBridge(root)
    const { run, port, token } = bridge
    const discovery = { v: 1 as const, run, port, token, pid: process.pid }
    if (writeDiscovery(root, discovery)) return bridge
    const other = readDiscovery(root)
    if (other && (await isLive(other)))
      throw new UserError("Hotpaint is already running for this project.")
    if (other) removeDiscovery(root, other.run)
    if (writeDiscovery(root, discovery)) return bridge
    throw new Error("another process is using the runtime folder")
  } catch (error) {
    await bridge?.close()
    if (error instanceof UserError) throw error
    const reason = error instanceof Error ? error.message : String(error)
    console.warn(`[hotpaint] Starting without Claude events: ${reason}`)
    return null
  }
}
