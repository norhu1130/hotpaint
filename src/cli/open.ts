import { join } from "node:path"
import { startBridge, type Bridge } from "../server/bridge"
import { isLive, readDiscovery, removeDiscovery, writeDiscovery } from "../server/discovery"
import { messageOf } from "../shared/errors"
import { TARGETS } from "./agents"
import { hookState } from "./managed"
import { readText, UserError } from "./project"

/** A bridge problem must leave the app usable, so only a duplicate run is fatal. */
export async function openBridge(root: string): Promise<Bridge | null> {
  let bridge: Bridge | null = null
  try {
    bridge = await startBridge(root)
    const { run, port, token } = bridge
    const discovery = { v: 1 as const, run, port, token, pid: process.pid }
    if (!writeDiscovery(root, discovery)) {
      const other = readDiscovery(root)
      if (other && (await isLive(other)))
        throw new UserError("Hotpaint is already running for this project.")
      if (other) removeDiscovery(root, other.run)
      if (!writeDiscovery(root, discovery))
        throw new Error("another process is using the runtime folder")
    }
  } catch (error) {
    await bridge?.close()
    if (error instanceof UserError) throw error
    const reason = messageOf(error)
    console.warn(`[hotpaint] Starting without the events of your agents: ${reason}`)
    return null
  }
  // Hooks are often kept out of version control, so a new clone or worktree has none.
  if (!TARGETS.some((target) => hookState(target, readText(join(root, target.file))) === "ready"))
    console.log(
      "[hotpaint] No agent is connected in this folder, so edits are not shown. Run `hotpaint init` here once.",
    )
  return bridge
}

export async function closeBridge(root: string, bridge: Bridge) {
  removeDiscovery(root, bridge.run)
  await bridge.close()
}
