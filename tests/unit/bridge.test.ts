import { mkdtempSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"
import { WebSocket } from "ws"
import { startBridge, type Bridge } from "../../src/server/bridge"
import {
  discoveryPath,
  isLive,
  readDiscovery,
  removeDiscovery,
  writeDiscovery,
} from "../../src/server/discovery"
import type { EventV1 } from "../../src/shared/protocol"

let bridge: Bridge
const opened: WebSocket[] = []
beforeEach(async () => void (bridge = await startBridge()))
afterEach(async () => {
  for (const socket of opened.splice(0)) socket.terminate()
  await bridge.close()
})

const event = (over: Partial<EventV1> = {}): EventV1 => ({
  v: 1,
  run: bridge.run,
  session: "s",
  op: "o",
  phase: "prepare",
  agent: "claude",
  tool: "Edit",
  fileKey: "f",
  at: 1,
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

function tab(origin?: string, run = bridge.run) {
  const socket = new WebSocket(`ws://127.0.0.1:${bridge.port}/v1/live?run=${run}`, { origin })
  opened.push(socket)
  const messages: { type: string; event?: EventV1 }[] = []
  socket.on("message", (data) => messages.push(JSON.parse(String(data))))
  const ready = new Promise<boolean>((resolve) => {
    socket.once("message", () => resolve(true))
    socket.once("error", () => resolve(false))
  })
  const active = (visible: boolean) => socket.send(JSON.stringify({ type: "active", visible }))
  return { socket, messages, ready, active }
}
/** Frames are ordered per socket, so a ping round trip proves earlier ones were handled. */
const flush = (socket: WebSocket) =>
  new Promise<void>((resolve) => {
    socket.once("pong", () => resolve())
    socket.ping()
  })

test("events need the capability, a valid body and the current run", async () => {
  const body = JSON.stringify(event())
  expect(await post(body, "wrong")).toBe(401)
  expect(await post("{")).toBe(400)
  expect(await post(JSON.stringify({ ...event(), extra: 1 }))).toBe(400)
  expect(await post(JSON.stringify(event({ run: "other" })))).toBe(409)
  expect(await post("x".repeat(9000))).toBe(413)
  expect(await post(body)).toBe(202)
})

test("tabs need the exact origin and run", async () => {
  expect(await tab("http://localhost:3000").ready).toBe(false)
  bridge.setAppPort(3000)
  expect(await tab("http://localhost:3000").ready).toBe(true)
  expect(await tab("http://127.0.0.1:3000").ready).toBe(true)
  expect(await tab("http://localhost:3001").ready).toBe(false)
  expect(await tab("https://localhost:3000").ready).toBe(false)
  expect(await tab("http://evil.test").ready).toBe(false)
  expect(await tab(undefined).ready).toBe(false)
  expect(await tab("http://localhost:3000", "other").ready).toBe(false)
})

test("only the most recently active visible tab receives events", async () => {
  bridge.setAppPort(3000)
  const [a, b] = [tab("http://localhost:3000"), tab("http://localhost:3000")]
  await Promise.all([a.ready, b.ready])
  a.active(true)
  await flush(a.socket)
  b.active(true)
  await flush(b.socket)
  await post(JSON.stringify(event()))
  await Promise.all([flush(a.socket), flush(b.socket)])
  expect(a.messages.map((m) => m.type)).toEqual(["hello"])
  expect(b.messages.map((m) => m.type)).toEqual(["hello", "event"])
  b.active(false)
  a.socket.send("garbage")
  await Promise.all([flush(a.socket), flush(b.socket)])
  expect(await post(JSON.stringify(event({ op: "p" })))).toBe(202)
  await Promise.all([flush(a.socket), flush(b.socket)])
  expect(b.messages).toHaveLength(2)
  // The tab that was in front before is still visible and takes over.
  expect(a.messages.map((m) => m.type)).toEqual(["hello", "event"])
  // With every tab hidden, the one used last still hears what happens meanwhile.
  a.active(false)
  await flush(a.socket)
  await post(JSON.stringify(event({ op: "q" })))
  await Promise.all([flush(a.socket), flush(b.socket)])
  expect(a.messages).toHaveLength(3)
  expect(b.messages).toHaveLength(2)
})

test("discovery is private, exclusive and removed only by its own run", async () => {
  const root = mkdtempSync(join(tmpdir(), "hotpaint-root-"))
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
  expect(readDiscovery(root)).toEqual(own)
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
