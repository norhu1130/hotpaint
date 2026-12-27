import {
  fingerprint,
  type HookV2,
  type Notice,
  type Owner,
  type ServerMessage,
} from "../shared/protocol"
import { fileAlias } from "./alias"
import { Owners, type Written } from "./owners"
import type { FileChange } from "./watch"

/** How long a change waits for the hook that started just before it. */
const OWNER_GRACE = 600
/** How long after it a hook can still correct whose a change is. A busy computer is slow. */
const CORRECTION = 15_000
/** How many changes are kept, and for how long. An agent can work for hours on its own. */
const JOURNAL = 1000
const JOURNAL_TTL = 12 * 60 * 60_000

/** The recent changes, and whose each of them is. */
export class Journal {
  /** Number of the last change. */
  seq = 0
  private owners = new Owners()
  private notices: Notice[] = []
  /** Changes that wait for a hook to claim them. */
  private undecided = new Map<number, { change: Written; timer: NodeJS.Timeout }>()

  /** Changes that nobody claimed in time. */
  private unclaimed = new Map<number, Written>()

  constructor(
    private token: string,
    private salt: string,
    private broadcast: (message: ServerMessage) => void,
  ) {}

  /** For a tab that was hidden, reloading or not yet open. */
  since(seq: number): Notice[] {
    return this.notices.filter((notice) => notice.seq > seq)
  }

  publish(change: FileChange) {
    const { file, at, kind } = change
    const written = { file, alias: fileAlias(this.token, file), at }
    const owner = this.owners.ownerOf(written)?.owner ?? null
    const mark = (tokens: string[]) => tokens.map((token) => fingerprint(this.salt, token))
    const seq = ++this.seq
    const notice: Notice = {
      seq,
      at,
      owner,
      kind,
      removed: mark(change.removed),
      added: mark(change.added),
    }
    this.notices.push(notice)
    while (this.notices.length > JOURNAL || at - this.notices[0]!.at > JOURNAL_TTL)
      this.notices.shift()
    this.broadcast({ type: "change", notice, replayed: false })
    if (owner) return
    const timer = setTimeout(() => this.decide(seq, "user"), OWNER_GRACE)
    this.undecided.set(seq, { change: written, timer })
  }

  /** The hook of a tool often arrives after the file it wrote. */
  receive(hook: HookV2) {
    this.owners.receive(hook)
    for (const [seq, { change }] of this.undecided) {
      const found = this.owners.ownerOf(change)
      if (found) this.decide(seq, found.owner)
    }
    for (const [seq, change] of this.unclaimed) {
      const found = this.owners.ownerOf(change)
      if (found) this.tell(seq, found.owner)
      if (found || Date.now() - change.at > CORRECTION) this.unclaimed.delete(seq)
    }
  }

  dispose() {
    for (const { timer } of this.undecided.values()) clearTimeout(timer)
  }

  private decide(seq: number, owner: Owner) {
    const waiting = this.undecided.get(seq)
    if (!waiting) return
    clearTimeout(waiting.timer)
    this.undecided.delete(seq)
    if (owner === "user") this.unclaimed.set(seq, waiting.change)
    if (this.unclaimed.size > JOURNAL) this.unclaimed.delete(this.unclaimed.keys().next().value!)
    this.tell(seq, owner)
  }

  private tell(seq: number, owner: Owner) {
    const notice = this.notices.find((entry) => entry.seq === seq)
    if (notice) notice.owner = owner
    this.broadcast({ type: "owner", seq, owner })
  }
}
