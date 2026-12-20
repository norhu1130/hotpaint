import { parseServerMessage, type ClientMessage, type EventV1 } from "../shared/protocol"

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
    private port: string,
    private run: string,
    private onState: (state: ConnectionState) => void,
    private onEvent: (event: EventV1) => void,
  ) {
    const { signal } = this.listeners
    document.addEventListener("visibilitychange", () => this.announce(), { signal })
    window.addEventListener("focus", () => this.announce(), { signal })
    window.addEventListener("pagehide", () => this.socket?.close(), { signal })
    window.addEventListener("pageshow", (event) => event.persisted && this.open(), { signal })
    this.open()
  }

  private open() {
    clearTimeout(this.timer)
    if (this.stopped || (this.socket && this.socket.readyState <= WebSocket.OPEN)) return
    this.onState("reconnecting")
    let socket: WebSocket
    try {
      socket = new WebSocket(
        `ws://127.0.0.1:${this.port}/v1/live?run=${encodeURIComponent(this.run)}`,
      )
    } catch {
      this.stopped = true
      return this.onState("offline")
    }
    this.socket = socket
    socket.onmessage = ({ data }) => {
      const message = parseServerMessage(data)
      if (!message || socket !== this.socket) return
      if (message.type === "hello") {
        if (message.run !== this.run) return socket.close()
        this.attempts = 0
        this.onState("connected")
        this.announce()
      } else if (message.event.run === this.run) this.onEvent(message.event)
    }
    socket.onclose = () => {
      if (this.stopped || socket !== this.socket) return
      this.socket = null
      if (++this.attempts >= MAX_ATTEMPTS) return this.onState("offline")
      this.onState("reconnecting")
      this.timer = window.setTimeout(() => this.open(), Math.min(250 * 2 ** this.attempts, 8000))
    }
  }

  private announce() {
    if (this.socket?.readyState !== WebSocket.OPEN) return
    const message: ClientMessage = {
      type: "active",
      visible: document.visibilityState === "visible",
    }
    this.socket.send(JSON.stringify(message))
  }

  close() {
    this.stopped = true
    this.listeners.abort()
    clearTimeout(this.timer)
    this.socket?.close()
    this.socket = null
  }
}
