import type { HookV2, Owner } from "../shared/protocol"

/** Hook and watcher run as separate processes and report a little late. */
const SLACK = 400
/** A formatter or a save hook rewrites the file right after the edit. */
const FOLLOW_UP = 2000
/** How long a tool ran that wrote one file, when only its end is known and not its duration. */
const UNKNOWN_SPAN = 3000
const CLOSED_TTL = 30_000
/** A tool that never reports its end, because the session was killed. */
const OPEN_TTL = 10 * 60_000
/** `hotpaint run` repeats every few seconds that its agent is still running. */
const RUN_TTL = 10_000
export const RUN_TOOL = "hotpaint-run"
const MAX_OPS = 256

type Op = {
  agent: string
  tool: string
  file?: string
  sub?: true
  from: number
  seen: number
  to?: number
}

/** A change of a file, with the alias a hook would use for that file. */
export type Written = { file: string; alias: string; at: number }

/**
 * Who wrote a file. A tool of an agent owns the changes that happen while it runs: of its one
 * file when it names one, of any file otherwise. Everything else is the developer's.
 */
export class Owners {
  private ops = new Map<string, Op>()
  private claimed = new Map<string, { at: number; owner: Owner }>()

  receive(hook: HookV2) {
    const key = `${hook.session}/${hook.op}`
    const op = this.ops.get(key)
    if (hook.phase === "idle") {
      // A tool that was denied or interrupted never reports its end.
      for (const [other, open] of this.ops)
        if (other.startsWith(`${hook.session}/`) && open.to === undefined)
          // A subagent in the background works on when the turn of its agent has ended.
          if (!(hook.sub && open.sub)) open.to = hook.at
    } else if (hook.phase === "prepare") {
      // A beginning after an end is a new run under an old name.
      if (!op || op.to !== undefined)
        this.ops.set(key, {
          agent: hook.agent,
          tool: hook.tool,
          file: hook.file,
          sub: hook.sub,
          from: hook.at,
          seen: hook.at,
        })
      else op.seen = hook.at
    } else {
      // An end without a beginning still tells when the tool ran.
      const from =
        op?.from ?? hook.at - (hook.spanMs ?? (hook.file === undefined ? 0 : UNKNOWN_SPAN))
      this.ops.set(key, {
        agent: op?.agent ?? hook.agent,
        tool: hook.tool,
        file: op?.file ?? hook.file,
        from,
        seen: hook.at,
        to: hook.at,
      })
    }
    this.prune(hook.at)
  }

  /** undefined while no tool explains the change. A late hook may still do so. */
  ownerOf(change: Written): { owner: Owner; tool: string } | undefined {
    let best: Op | undefined
    for (const op of this.ops.values()) {
      if (op.file !== undefined && op.file !== change.alias) continue
      if (change.at < op.from - SLACK) continue
      if (op.to !== undefined && change.at > op.to + SLACK) continue
      if (op.to === undefined && op.tool === RUN_TOOL && change.at > op.seen + RUN_TTL) continue
      // With two agents at work, the one that named the file wrote it, or else the one that
      // began last.
      const named = Number(op.file !== undefined) - Number(best?.file !== undefined)
      if (!best || named > 0 || (named === 0 && op.from > best.from)) best = op
    }
    if (best) {
      this.claimed.set(change.file, { at: change.at, owner: best.agent })
      return { owner: best.agent, tool: best.tool }
    }
    const last = this.claimed.get(change.file)
    if (last && change.at >= last.at && change.at - last.at <= FOLLOW_UP) {
      this.claimed.set(change.file, { at: change.at, owner: last.owner })
      return { owner: last.owner, tool: "follow-up" }
    }
    return undefined
  }

  private prune(now: number) {
    for (const [key, op] of this.ops) {
      const expired = op.to === undefined ? now - op.seen > OPEN_TTL : now - op.to > CLOSED_TTL
      if (expired) this.ops.delete(key)
    }
    while (this.ops.size > MAX_OPS) this.ops.delete(this.ops.keys().next().value!)
    for (const [file, { at }] of this.claimed) if (now - at > CLOSED_TTL) this.claimed.delete(file)
  }
}
