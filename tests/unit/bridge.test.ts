import { mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { connect, type AddressInfo } from "node:net"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"
import { WebSocket } from "ws"
import { closeBridge, openBridge } from "../../src/cli/open"
import { startBridge, type Bridge } from "../../src/server/bridge"
import {
  discoveryPath,
  isLive,
  readDiscovery,
  readStatus,
  removeDiscovery,
  writeDiscovery,
} from "../../src/server/discovery"
import type { FileChange } from "../../src/server/watch"
import { fingerprint, type HookV2, type Notice } from "../../src/shared/protocol"
import { tempFolder } from "./folder"

let bridge: Bridge
const opened: WebSocket[] = []
beforeEach(async () => void (bridge = await startBridge()))
afterEach(async () => {
  for (const socket of opened.splice(0)) socket.terminate()
  await bridge.close()
})

const hook = (over: Partial<HookV2> = {}): HookV2 => ({
  v: 2,
  run: bridge.run,
  session: "s",
  op: "o",
  phase: "prepare",
  agent: "claude",
  tool: "Bash",
  at: Date.now(),
  ...over,
})
const post = async (body: string, token = bridge.token) =>
  (
    await fetch(`http://127.0.0.1:${bridge.port}/v1/events`, {
      method: "POST",
      body,
      headers: { authorization: `Bearer ${token}` },
    })
  ).status
const change = (over: Partial<FileChange> = {}): FileChange => ({
  file: "app/Hero.tsx",
  at: Date.now(),
  kind: "markup",
  removed: ["t:Old words"],
  added: ["t:New words"],
  ...over,
})

type Message = { type: string; notice?: Notice; seq?: number; owner?: string; salt?: string }
function tab(origin?: string, run = bridge.run) {
  const socket = new WebSocket(`ws://127.0.0.1:${bridge.port}/v1/live?run=${run}`, { origin })
  opened.push(socket)
  const messages: Message[] = []
  socket.on("message", (data) => messages.push(JSON.parse(String(data))))
  const ready = new Promise<boolean>((resolve) => {
    socket.once("message", () => resolve(true))
    socket.once("error", () => resolve(false))
  })
  const since = (seq: number) => socket.send(JSON.stringify({ type: "since", seq }))
  return { socket, messages, ready, since }
}
/** Frames are ordered per socket, so a ping round trip proves earlier ones were handled. */
const flush = (socket: WebSocket) =>
  new Promise<void>((resolve) => {
    socket.once("pong", () => resolve())
    socket.ping()
  })
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test("hooks need the capability, a valid body and the current run", async () => {
  expect(await post(JSON.stringify(hook()), "wrong")).toBe(401)
  expect(await post("{")).toBe(400)
  expect(await post(JSON.stringify({ ...hook(), source: "x" }))).toBe(400)
  expect(await post(JSON.stringify(hook({ run: "other" })))).toBe(409)
  expect(await post("x".repeat(9000))).toBe(413)
  expect(await post(JSON.stringify(hook()))).toBe(202)
})

test("tabs need the exact origin and run", async () => {
  expect(await tab("http://localhost:3000").ready).toBe(false)
  bridge.setAppPort(3000)
  expect(await tab("http://localhost:3000").ready).toBe(true)
  expect(await tab("http://127.0.0.1:3000").ready).toBe(true)
  expect(await tab("http://localhost:3001").ready).toBe(false)
  expect(await tab("http://evil.example").ready).toBe(false)
  expect(await tab(undefined).ready).toBe(false)
  expect(await tab("http://localhost:3000", "old").ready).toBe(false)
})

test("a page of another server connects when its origin is allowed", async () => {
  bridge.setAppPort(5173)
  bridge.allowPages((origin) => origin === "http://localhost:8000")
  expect(await tab("http://localhost:8000").ready).toBe(true)
  expect(await tab("http://localhost:5173").ready).toBe(true)
  expect(await tab("http://localhost:8001").ready).toBe(false)
  expect(await tab("http://localhost:8000", "old").ready).toBe(false)
})

test("a file change reaches every tab as fingerprints, never as text", async () => {
  bridge.setAppPort(3000)
  const [a, b] = [tab("http://localhost:3000"), tab("http://localhost:3000")]
  await Promise.all([a.ready, b.ready])
  const salt = a.messages[0]!.salt!
  bridge.publish(change())
  await Promise.all([flush(a.socket), flush(b.socket)])
  for (const { messages } of [a, b]) {
    expect(messages.map((m) => m.type)).toEqual(["hello", "change"])
    expect(messages[1]!.notice).toMatchObject({
      seq: 1,
      kind: "markup",
      owner: null,
      removed: [fingerprint(salt, "t:Old words")],
      added: [fingerprint(salt, "t:New words")],
    })
    expect(JSON.stringify(messages)).not.toMatch(/words|Hero/)
  }
})

test("the owner is Claude when a tool ran at that time, and the developer otherwise", async () => {
  bridge.setAppPort(3000)
  const a = tab("http://localhost:3000")
  await a.ready
  // Nobody claims it: after a short wait it is the developer's own save.
  bridge.publish(change())
  await wait(750)
  await flush(a.socket)
  expect(a.messages.slice(1)).toMatchObject([
    { type: "change", notice: { seq: 1, owner: null } },
    { type: "owner", seq: 1, owner: "user" },
  ])
  // The hook of a tool arrives a moment after the file it wrote.
  bridge.publish(change())
  await post(JSON.stringify(hook({ op: "late" })))
  await flush(a.socket)
  expect(a.messages.slice(3)).toMatchObject([
    { type: "change", notice: { seq: 2, owner: null } },
    { type: "owner", seq: 2, owner: "claude" },
  ])
  // A tool that is already running owns the change at once.
  bridge.publish(change())
  await flush(a.socket)
  expect(a.messages.at(-1)).toMatchObject({ type: "change", notice: { seq: 3, owner: "claude" } })
})

test("a tab that was away is told what it missed, and a new tab gets no history", async () => {
  bridge.setAppPort(3000)
  await post(JSON.stringify(hook()))
  bridge.publish(change())
  bridge.publish(change({ file: "app/page.tsx" }))
  const a = tab("http://localhost:3000")
  await a.ready
  expect(a.messages[0]).toMatchObject({ type: "hello", seq: 2 })
  // A new page asks from the present.
  a.since(2)
  await flush(a.socket)
  expect(a.messages).toHaveLength(1)
  // A page that was reloaded by the first edit asks from before it.
  a.since(0)
  a.socket.send("garbage")
  await flush(a.socket)
  expect(a.messages.slice(1)).toMatchObject([
    { type: "change", replayed: true, notice: { seq: 1, owner: "claude" } },
    { type: "change", replayed: true, notice: { seq: 2, owner: "claude" } },
  ])
})

test("discovery is private, exclusive and removed only by its own run", async () => {
  const root = tempFolder("root")
  const own = {
    v: 1 as const,
    run: bridge.run,
    port: bridge.port,
    token: bridge.token,
    pid: process.pid,
  }
  expect(writeDiscovery(root, own)).toBe(true)
  expect(writeDiscovery(root, own)).toBe(false)
  expect(statSync(discoveryPath(root)).mode & 0o777).toBe(0o600)
  expect(readDiscovery(root)).toMatchObject(own)
  expect(await isLive(own)).toBe(true)
  expect(await isLive({ ...own, run: "other" })).toBe(false)
  removeDiscovery(root, "other")
  expect(readDiscovery(root)).not.toBeNull()
  removeDiscovery(root, own.run)
  expect(readDiscovery(root)).toBeNull()
})

test("the liveness check never reveals the run", async () => {
  const url = `http://127.0.0.1:${bridge.port}/v1/health`
  for (const path of [url, `${url}?run=other`]) {
    const response = await fetch(path)
    expect(response.status).toBe(404)
    expect(await response.text()).toBe("")
  }
  const known = await fetch(`${url}?run=${bridge.run}`)
  expect(known.status).toBe(204)
  expect(await known.text()).toBe("")
})

test("the status tells which hooks reported and how many pages are connected, to the owner only", async () => {
  const discovery = {
    v: 1 as const,
    run: bridge.run,
    port: bridge.port,
    token: bridge.token,
    pid: 1,
  }
  expect(await readStatus(discovery)).toEqual({ tabs: 0, agents: {} })
  bridge.setAppPort(4321)
  await tab("http://localhost:4321").ready
  const before = Date.now()
  await post(JSON.stringify(hook({ agent: "codex" })))
  // Started with `hotpaint run`: that proves nothing about hooks.
  await post(JSON.stringify(hook({ agent: "aider", tool: "hotpaint-run" })))
  const status = await readStatus(discovery)
  expect(status).toMatchObject({ tabs: 1 })
  expect(Object.keys(status!.agents)).toEqual(["codex"])
  expect(status!.agents.codex).toBeGreaterThanOrEqual(before)
  expect(await readStatus({ ...discovery, token: "wrong" })).toBeNull()
  expect((await fetch(`http://127.0.0.1:${bridge.port}/v1/status`)).status).toBe(401)
})

test("a connection that breaks off while it is refused does no harm", async () => {
  const failures: unknown[] = []
  const failed = (error: unknown) => failures.push(error)
  process.on("uncaughtException", failed)
  for (const path of ["/", "//", "/v1/live"]) {
    const socket = connect(bridge.port, "127.0.0.1")
    socket.on("error", () => {})
    await new Promise((resolve) => socket.once("connect", resolve))
    const head = "Host: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"
    socket.write(`GET ${path} HTTP/1.1\r\n${head}`, () => socket.resetAndDestroy())
    await wait(50)
  }
  process.off("uncaughtException", failed)
  expect(failures).toEqual([])
  expect(await post(JSON.stringify(hook()))).toBe(202)
})

test("the folders next to the app can change while it runs", async () => {
  const top = tempFolder("others")
  for (const folder of ["app", "one", "two"]) mkdirSync(join(top, folder))
  const own = await startBridge(join(top, "app"), ["../one"])
  own.setAppPort(3000)
  const socket = new WebSocket(`ws://127.0.0.1:${own.port}/v1/live?run=${own.run}`, {
    origin: "http://localhost:3000",
  })
  const files: unknown[] = []
  socket.on("message", (data) => files.push(JSON.parse(String(data)).notice?.kind))
  await new Promise((resolve) => socket.once("open", resolve))
  own.watchOthers(["../two"])
  await wait(200)
  writeFileSync(join(top, "one/a.html"), "<p>One</p>")
  await wait(400)
  expect(files.filter(Boolean)).toEqual([])
  writeFileSync(join(top, "two/a.html"), "<p>Two</p>")
  await wait(400)
  expect(files.filter(Boolean)).toEqual(["markup"])
  socket.terminate()
  await own.close()
})

test("a page connects once when the plugin is twice in a config", async () => {
  const server = createServer()
  for (let i = 0; i < 2; i++)
    server.on("upgrade", (request, socket, head) => bridge.connect(request, socket, head))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  bridge.setAppPort(port)
  const socket = new WebSocket(`ws://127.0.0.1:${port}/live?run=${bridge.run}`, {
    origin: `http://localhost:${port}`,
  })
  opened.push(socket)
  const hello = await new Promise((resolve, reject) => {
    socket.once("message", (data) => resolve(JSON.parse(String(data)).type))
    socket.once("error", reject)
  })
  expect(hello).toBe("hello")
  server.closeAllConnections()
  server.close()
})

test("a hook file that cannot be read does not keep the app from starting", async () => {
  const root = realpathSync(tempFolder("unreadable"))
  // Docker makes a folder of a file that is not there.
  mkdirSync(join(root, ".codex/hooks.json"), { recursive: true })
  const own = await openBridge(root)
  expect(own).not.toBeNull()
  await closeBridge(root, own!)
})
