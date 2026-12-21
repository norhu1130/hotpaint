import { request } from "node:http"
import { readDiscovery } from "../server/discovery"
import { reduceHook } from "./reduce"

const STDIN_LIMIT = 16 * 1024 * 1024
const DEADLINE = 1500
const REQUEST_TIMEOUT = 400

// Hooks must never slow down, fail or steer the agent: no output and always exit 0.
const quit = () => process.exit(0)
process.on("uncaughtException", quit)
process.on("unhandledRejection", quit)
setTimeout(quit, DEADLINE).unref()

async function main() {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > STDIN_LIMIT) return
    chunks.push(chunk)
  }
  const payload: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"))

  for (const root of [process.env.CLAUDE_PROJECT_DIR, process.cwd()]) {
    const discovery = root ? readDiscovery(root) : null
    if (!root || !discovery) continue
    // The time this process began is the closest it gets to when the tool began or ended.
    const event = reduceHook(payload, { root, ...discovery, now: performance.timeOrigin })
    if (event) await deliver(discovery.port, discovery.token, JSON.stringify(event))
    return
  }
}

function deliver(port: number, token: string, body: string): Promise<void> {
  return new Promise((resolve) => {
    const outgoing = request(
      {
        host: "127.0.0.1",
        port,
        path: "/v1/events",
        method: "POST",
        timeout: REQUEST_TIMEOUT,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
      },
      (response) => {
        response.resume()
        resolve()
      },
    )
    outgoing.on("timeout", () => outgoing.destroy())
    outgoing.on("error", () => resolve())
    outgoing.end(body)
  })
}

void main().then(quit, quit)
