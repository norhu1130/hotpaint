import { randomBytes, timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { WebSocketServer, type WebSocket } from "ws"
import {
  MAX_EVENT_BYTES,
  parseClientMessage,
  parseEvent,
  type ServerMessage,
} from "../shared/protocol"

export type Bridge = {
  port: number
  run: string
  token: string
  /** Allow the page origin once Next.js has reported its real port. */
  setAppPort(port: number): void
  close(): Promise<void>
}

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}

export async function startBridge(): Promise<Bridge> {
  const run = randomBytes(12).toString("base64url")
  const token = randomBytes(32).toString("base64url")
  // Empty until the port is known, so early connections fail closed.
  let origins = new Set<string>()
  const tabs = new Set<WebSocket>()
  /** Visible tabs and all tabs, the most recently active one last. */
  const visible = new Set<WebSocket>()
  const recent = new Set<WebSocket>()
  /** Without a visible tab the last one used gets the events, to show them on return. */
  const activeTab = () => [...visible].at(-1) ?? [...recent].at(-1)

  const server = createServer((request, response) => void handle(request, response))
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 })

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const reply = (status: number, body = "") => {
      response.writeHead(status, { "content-type": "application/json", connection: "close" })
      response.end(body)
    }
    // Liveness check for a caller that already knows the run. The run is never sent back.
    if (request.method === "GET" && request.url?.split("?")[0] === "/v1/health") {
      const asked = new URL(request.url, "http://127.0.0.1").searchParams.get("run") ?? ""
      return reply(same(asked, run) ? 204 : 404)
    }
    if (request.url !== "/v1/events") return reply(404)
    if (request.method !== "POST") return reply(405)
    if (!same(request.headers.authorization ?? "", `Bearer ${token}`)) return reply(401)

    const chunks: Buffer[] = []
    let size = 0
    try {
      for await (const chunk of request as AsyncIterable<Buffer>) {
        size += chunk.length
        if (size > MAX_EVENT_BYTES) return reply(413)
        chunks.push(chunk)
      }
    } catch {
      return
    }
    let event
    try {
      event = parseEvent(JSON.parse(Buffer.concat(chunks).toString("utf8")))
    } catch {
      event = null
    }
    if (!event) return reply(400)
    if (event.run !== run) return reply(409)
    const active = activeTab()
    if (active) send(active, { type: "event", event })
    reply(202)
  }

  function send(tab: WebSocket, message: ServerMessage) {
    if (tab.readyState === tab.OPEN) tab.send(JSON.stringify(message))
  }

  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => socket.destroy())
    const url = new URL(request.url ?? "/", "http://127.0.0.1")
    const allowed =
      url.pathname === "/v1/live" &&
      url.searchParams.get("run") === run &&
      origins.has(request.headers.origin ?? "")
    if (!allowed) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n")
      return
    }
    sockets.handleUpgrade(request, socket, head, (tab) => {
      tabs.add(tab)
      tab.on("message", (data, binary) => {
        const message = binary ? null : parseClientMessage(String(data))
        if (!message) return
        // When the front tab closes or hides, the one before it takes over.
        visible.delete(tab)
        if (message.visible) visible.add(tab)
        recent.delete(tab)
        recent.add(tab)
      })
      tab.on("close", () => {
        tabs.delete(tab)
        visible.delete(tab)
        recent.delete(tab)
      })
      tab.on("error", () => tab.terminate())
      send(tab, { type: "hello", run })
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
  // A late server error must not take the dev server down with it.
  server.on("error", () => {})

  return {
    port: (server.address() as AddressInfo).port,
    run,
    token,
    setAppPort(port) {
      origins = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`])
    },
    async close() {
      for (const tab of tabs) tab.terminate()
      sockets.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
