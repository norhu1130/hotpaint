import { parseServerMessage, type ClientMessage, type Notice, type Owner } from "../shared/protocol"

type Handlers = {
  state(state: ConnectionState): void
  /** The key for fingerprints. Sent once per connection, before any change. */
  salt(salt: string): void
  change(notice: Notice, replayed: boolean): void
  owner(seq: number, owner: Owner): void
}

export type ConnectionState = "connected" | "reconnecting" | "offline"

const MAX_ATTEMPTS = 8

/** Event stream from the local bridge. Gives up quietly so a missing bridge never matters. */
export class Connection {
  private socket: WebSocket | null = null
  private timer = 0
  private attempts = 0
  private stopped = false
  private listeners = new AbortController()

  constructor(
    /** Tried in turn until one answers. */
    private addresses: string[],
    private run: string,
    private on: Handlers,
  ) {
    const { signal } = this.listeners
    window.addEventListener("pagehide", () => this.socket?.close(), { signal })
    window.addEventListener("pageshow", (event) => event.persisted && this.open(), { signal })
    document.addEventListener("visibilitychange", () => this.tryAgain(), { signal })
    this.open()
  }

  /**
   * The last change this page has dealt with. It outlives a reload, so that a page reloaded
   * by an edit is told about that edit again.
   */
  private get key() {
    return `hotpaint:seen:${this.run}`
  }

  private lastSeen(): number | null {
    try {
      const value = sessionStorage.getItem(this.key)
      return value === null ? null : Number(value)
    } catch {
      return null
    }
  }

  seen(seq: number) {
    try {
      if (seq > (this.lastSeen() ?? -1)) sessionStorage.setItem(this.key, String(seq))
    } catch {
      // Without storage a reload forgets, and the edit before it is not pointed out.
    }
  }

  /** A tunnel to another computer can be down for longer than the attempts take. */
  private tryAgain() {
    if (document.visibilityState !== "visible" || this.attempts < MAX_ATTEMPTS) return
    this.attempts = MAX_ATTEMPTS - this.addresses.length
    this.open()
  }

  private open(): void {
    clearTimeout(this.timer)
    if (this.stopped || (this.socket && this.socket.readyState <= WebSocket.OPEN)) return
    this.on.state("reconnecting")
    const address = this.addresses[this.attempts % this.addresses.length]
    if (address === undefined) {
      this.stopped = true
      return this.on.state("offline")
    }
    let socket: WebSocket
    try {
      socket = new WebSocket(`${address}?run=${encodeURIComponent(this.run)}`)
    } catch {
      // The page may never connect to this one.
      this.addresses = this.addresses.filter((other) => other !== address)
      return this.open()
    }
    this.socket = socket
    socket.onmessage = ({ data }) => {
      const message = parseServerMessage(data)
      if (!message || socket !== this.socket) return
      if (message.type === "hello") {
        if (message.run !== this.run) return socket.close()
        this.attempts = 0
        this.on.salt(message.salt)
        this.on.state("connected")
        // A page that has never seen a change starts from now and gets no history.
        const since: ClientMessage = { type: "since", seq: this.lastSeen() ?? message.seq }
        this.seen(since.seq)
        socket.send(JSON.stringify(since))
      } else if (message.type === "change") this.on.change(message.notice, message.replayed)
      else this.on.owner(message.seq, message.owner)
    }
    const ended = () => {
      if (this.stopped || socket !== this.socket) return
      this.socket = null
      if (++this.attempts >= MAX_ATTEMPTS) return this.on.state("offline")
      this.on.state("reconnecting")
      this.timer = window.setTimeout(() => this.open(), Math.min(250 * 2 ** this.attempts, 8000))
    }
    socket.onclose = ended
    // For an address that the page may not connect to, Chrome reports an error and no end.
    socket.onerror = ended
  }

  close() {
    this.stopped = true
    this.listeners.abort()
    clearTimeout(this.timer)
    this.socket?.close()
    this.socket = null
  }
}
