import { randomBytes, timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { WebSocketServer, type WebSocket } from "ws"
import {
  fingerprint,
  MAX_EVENT_BYTES,
  parseClientMessage,
  parseHook,
  type Notice,
  type Owner,
  type ServerMessage,
} from "../shared/protocol"
import { fileAlias } from "../hooks/reduce"
import { Owners, RUN_TOOL, type Written } from "./owners"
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

/** How long a change waits for the hook that started just before it. */
const OWNER_GRACE = 600
const JOURNAL = 64
const HEARD = 32
const JOURNAL_TTL = 10 * 60_000

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}

/** `root` is the project to watch. Without it, changes come from `publish` only. */
export async function startBridge(root?: string): Promise<Bridge> {
  const run = randomBytes(12).toString("base64url")
  const token = randomBytes(32).toString("base64url")
  const salt = randomBytes(9).toString("base64url")
  // Empty until the port is known, so early connections fail closed.
  let origins = new Set<string>()
  const tabs = new Set<WebSocket>()
  const owners = new Owners()
  /** Recent changes, for a tab that was hidden, reloading or not yet open. */
  const journal: Notice[] = []
  /** When a hook of each agent last reported, for `hotpaint doctor`. */
  const heard = new Map<string, number>()
  const undecided = new Map<number, { change: Written; timer: NodeJS.Timeout }>()
  let seq = 0

  const server = createServer((request, response) => void handle(request, response))
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 })

  function send(tab: WebSocket, message: ServerMessage) {
    if (tab.readyState === tab.OPEN) tab.send(JSON.stringify(message))
  }
  const broadcast = (message: ServerMessage) => {
    for (const tab of tabs) send(tab, message)
  }

  function decide(number: number, owner: Owner) {
    const waiting = undecided.get(number)
    if (!waiting) return
    clearTimeout(waiting.timer)
    undecided.delete(number)
    const notice = journal.find((entry) => entry.seq === number)
    if (notice) notice.owner = owner
    broadcast({ type: "owner", seq: number, owner })
  }

  function publish(change: FileChange) {
    const written = { file: change.file, alias: fileAlias(token, change.file), at: change.at }
    const owner = owners.ownerOf(written)?.owner ?? null
    const mark = (tokens: string[]) => tokens.map((token) => fingerprint(salt, token))
    const notice: Notice = {
      seq: ++seq,
      at: change.at,
      owner,
      kind: change.kind,
      removed: mark(change.removed),
      added: mark(change.added),
    }
    journal.push(notice)
    while (journal.length > JOURNAL || change.at - journal[0]!.at > JOURNAL_TTL) journal.shift()
    broadcast({ type: "change", notice, replayed: false })
    if (owner) return
    const number = notice.seq
    const timer = setTimeout(() => decide(number, "user"), OWNER_GRACE)
    undecided.set(number, { change: written, timer })
  }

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
    let hook
    try {
      hook = parseHook(JSON.parse(Buffer.concat(chunks).toString("utf8")))
    } catch {
      hook = null
    }
    if (!hook) return reply(400)
    if (hook.run !== run) return reply(409)
    owners.receive(hook)
    // `hotpaint run` says nothing about the hooks of the agent it starts.
    if (hook.tool !== RUN_TOOL && (heard.has(hook.agent) || heard.size < HEARD))
      heard.set(hook.agent, Date.now())
    // The hook of a tool often arrives after the file it wrote.
    for (const [number, { change }] of undecided) {
      const found = owners.ownerOf(change)
      if (found) decide(number, found.owner)
    }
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
        for (const notice of journal)
          if (notice.seq > message.seq) send(tab, { type: "change", notice, replayed: true })
      })
      tab.on("close", () => tabs.delete(tab))
      tab.on("error", () => tab.terminate())
      send(tab, { type: "hello", run, salt, seq })
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
  const watching = root === undefined ? null : watchProject(root, publish)
  // A late server error must not take the dev server down with it.
  server.on("error", () => {})

  return {
    port: (server.address() as AddressInfo).port,
    run,
    token,
    setAppPort(port) {
      origins = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`])
    },
    check: (path) => watching?.check(path),
    publish,
    async close() {
      watching?.stop()
      for (const { timer } of undecided.values()) clearTimeout(timer)
      for (const tab of tabs) tab.terminate()
      sockets.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
