import { randomBytes, timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { WebSocketServer, type WebSocket } from "ws"
import {
  MAX_EVENT_BYTES,
  parseClientMessage,
  parseHook,
  type HookV2,
  type ServerMessage,
} from "../shared/protocol"
import { Journal } from "./journal"
import { RUN_TOOL } from "./owners"
import { watchProject, type FileChange } from "./watch"

export type Bridge = {
  port: number
  run: string
  token: string
  /** Allow the page origin once Next.js has reported its real port. */
  setAppPort(port: number): void
  /** Look at a file now, before the page can change because of it. */
  check(path: string): void
  /** Report a change of a UI file. The watcher does this. Tests call it directly. */
  publish(change: FileChange): void
  close(): Promise<void>
}

/** Of how many agents it is kept when they were last heard. */
const HEARD = 32

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}

/** What a hook sent. A number is the status to refuse it with, null means it hung up. */
async function readHook(request: IncomingMessage): Promise<HookV2 | number | null> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of request as AsyncIterable<Buffer>) {
      size += chunk.length
      if (size > MAX_EVENT_BYTES) return 413
      chunks.push(chunk)
    }
  } catch {
    return null
  }
  try {
    return parseHook(JSON.parse(Buffer.concat(chunks).toString("utf8"))) ?? 400
  } catch {
    return 400
  }
}

/** On a free port of this machine only. */
async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
  // A late error must not take the dev server down with it.
  server.on("error", () => {})
  return (server.address() as AddressInfo).port
}

/** `root` is the project to watch. Without it, changes come from `publish` only. */
export async function startBridge(root?: string): Promise<Bridge> {
  const run = randomBytes(12).toString("base64url")
  const token = randomBytes(32).toString("base64url")
  const salt = randomBytes(9).toString("base64url")
  // Empty until the port is known, so early connections fail closed.
  let origins = new Set<string>()
  const tabs = new Set<WebSocket>()
  /** When a hook of each agent last reported, for `hotpaint doctor`. */
  const heard = new Map<string, number>()
  const server = createServer((request, response) => void handle(request, response))
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 })

  function send(tab: WebSocket, message: ServerMessage) {
    if (tab.readyState === tab.OPEN) tab.send(JSON.stringify(message))
  }
  const broadcast = (message: ServerMessage) => {
    for (const tab of tabs) send(tab, message)
  }

  const journal = new Journal(token, salt, broadcast)

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const reply = (status: number, body = "") => {
      response.writeHead(status, { "content-type": "text/plain", "cache-control": "no-store" })
      response.end(body)
    }
    if (request.method === "GET" && request.url?.split("?")[0] === "/v1/health") {
      const asked = new URL(request.url, "http://127.0.0.1").searchParams.get("run")
      return reply(asked !== null && same(asked, run) ? 204 : 404)
    }
    const method = { "/v1/events": "POST", "/v1/status": "GET" }[request.url ?? ""]
    if (!method) return reply(404)
    if (request.method !== method) return reply(405)
    const header = request.headers.authorization ?? ""
    if (!header.startsWith("Bearer ") || !same(header.slice(7), token)) return reply(401)
    if (method === "GET")
      return reply(200, JSON.stringify({ tabs: tabs.size, agents: Object.fromEntries(heard) }))
    const hook = await readHook(request)
    if (hook === null) return
    if (typeof hook === "number") return reply(hook)
    if (hook.run !== run) return reply(409)
    // `hotpaint run` says nothing about the hooks of the agent it starts.
    if (hook.tool !== RUN_TOOL && (heard.has(hook.agent) || heard.size < HEARD))
      heard.set(hook.agent, Date.now())
    journal.receive(hook)
    reply(202)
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
        for (const notice of journal.since(message.seq))
          send(tab, { type: "change", notice, replayed: true })
      })
      tab.on("close", () => tabs.delete(tab))
      tab.on("error", () => tab.terminate())
      send(tab, { type: "hello", run, salt, seq: journal.seq })
    })
  })

  const port = await listen(server)
  const publish = (change: FileChange) => journal.publish(change)
  const watching = root === undefined ? null : watchProject(root, publish)

  return {
    port,
    run,
    token,
    setAppPort(app) {
      origins = new Set([`http://localhost:${app}`, `http://127.0.0.1:${app}`])
    },
    check: (path) => watching?.check(path),
    publish,
    async close() {
      watching?.stop()
      journal.dispose()
      for (const tab of tabs) tab.terminate()
      sockets.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
