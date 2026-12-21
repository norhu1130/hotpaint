import type { HookV2, Owner } from "../shared/protocol"

/** Hook and watcher run as separate processes and report a little late. */
const SLACK = 400
/** A formatter or a save hook rewrites the file right after the edit. */
const FOLLOW_UP = 2000
const CLOSED_TTL = 30_000
/** A tool that never reports its end, because the session was killed. */
const OPEN_TTL = 10 * 60_000
const MAX_OPS = 256

type Op = { tool: string; file?: string; from: number; to?: number }

/** A change of a file, with the alias a hook would use for that file. */
export type Written = { file: string; alias: string; at: number }

/**
 * Who wrote a file. A tool of Claude owns the changes that happen while it runs: of its one
 * file when it names one, of any file otherwise. Everything else is the developer's.
 */
export class Owners {
  private ops = new Map<string, Op>()
  private claimed = new Map<string, number>()

  receive(hook: HookV2) {
    const key = `${hook.session}/${hook.op}`
    const op = this.ops.get(key)
    if (hook.phase === "idle") {
      // A tool that was denied or interrupted never reports its end.
      for (const [other, open] of this.ops)
        if (other.startsWith(`${hook.session}/`) && open.to === undefined) open.to = hook.at
    } else if (hook.phase === "prepare") {
      // A beginning after an end is a new run under an old name.
      if (!op || op.to !== undefined)
        this.ops.set(key, { tool: hook.tool, file: hook.file, from: hook.at })
    } else {
      // An end without a beginning still tells when the tool ran.
      const from = op?.from ?? hook.at - (hook.spanMs ?? 0)
      this.ops.set(key, { tool: hook.tool, file: op?.file ?? hook.file, from, to: hook.at })
    }
    this.prune(hook.at)
  }

  /** undefined while no tool explains the change. A late hook may still do so. */
  ownerOf(change: Written): { owner: Owner; tool: string } | undefined {
    for (const op of this.ops.values()) {
      if (op.file !== undefined && op.file !== change.alias) continue
      if (change.at < op.from - SLACK) continue
      if (op.to !== undefined && change.at > op.to + SLACK) continue
      this.claimed.set(change.file, change.at)
      return { owner: "claude", tool: op.tool }
    }
    const last = this.claimed.get(change.file)
    if (last !== undefined && change.at >= last && change.at - last <= FOLLOW_UP) {
      this.claimed.set(change.file, change.at)
      return { owner: "claude", tool: "follow-up" }
    }
    return undefined
  }

  private prune(now: number) {
    for (const [key, op] of this.ops) {
      const expired = op.to === undefined ? now - op.from > OPEN_TTL : now - op.to > CLOSED_TTL
      if (expired) this.ops.delete(key)
    }
    while (this.ops.size > MAX_OPS) this.ops.delete(this.ops.keys().next().value!)
    for (const [file, at] of this.claimed) if (now - at > CLOSED_TTL) this.claimed.delete(file)
  }
}
