import { readFileSync } from "node:fs"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import { dirname, join, posix } from "node:path"
import type { Bridge } from "../server/bridge"
import { closeBridge, openBridge } from "../server/open"

/** The parts of Vite that are used here. Its own types would tie Hotpaint to one version. */
type Config = { root: string; base: string; configFile?: string }
type DevServer = {
  config: Config
  httpServer: Pick<Server, "address" | "on" | "listening"> | null
  middlewares: {
    use(
      path: string,
      handler: (request: IncomingMessage, response: ServerResponse, next: () => void) => void,
    ): void
  }
}

const CLIENT = "@hotpaint/client.js"

/**
 * One bridge for each project. When its config changes, Vite makes the new server before it
 * closes the old one, and both use the same bridge for that moment.
 */
const shared = new Map<string, { bridge: Promise<Bridge | null>; users: number }>()

function acquire(root: string) {
  const entry = shared.get(root) ?? { bridge: openBridge(root), users: 0 }
  shared.set(root, entry)
  entry.users++
  let released = false
  const release = async () => {
    if (released) return
    released = true
    if (--entry.users > 0) return
    shared.delete(root)
    const bridge = await entry.bridge.catch(() => null)
    if (bridge) await closeBridge(root, bridge)
  }
  return { bridge: entry.bridge, release }
}

/** The client as Next.js would compile it, with the address of the bridge filled in. */
function clientFor(bridge: Bridge): string {
  return readFileSync(join(__dirname, "client.js"), "utf8")
    .replaceAll("process.env.NEXT_PUBLIC_HOTPAINT_PORT", JSON.stringify(String(bridge.port)))
    .replaceAll("process.env.NEXT_PUBLIC_HOTPAINT_RUN", JSON.stringify(bridge.run))
}

/** Loads Hotpaint into the page of a Vite dev server. A production build never sees it. */
export default function hotpaint() {
  let active = false
  let base = "/"
  return {
    name: "hotpaint",
    apply: "serve" as const,

    async configureServer(server: DevServer) {
      const { config, httpServer } = server
      // Vitest starts a server with the same config, and a server inside another has no port.
      if (!httpServer || process.env.VITEST) return
      const root = config.configFile ? dirname(config.configFile) : config.root
      const { bridge: opening, release } = acquire(root)
      let bridge: Bridge | null
      try {
        bridge = await opening
      } catch (error) {
        await release()
        console.warn(`[hotpaint] Off: ${error instanceof Error ? error.message : String(error)}`)
        return
      }
      if (!bridge) return release()
      const meet = () => {
        const address = httpServer.address()
        if (address && typeof address === "object") bridge.setAppPort(address.port)
      }
      if (httpServer.listening) meet()
      httpServer.on("listening", meet)
      httpServer.on("close", () => void release())

      base = config.base.startsWith("/") ? config.base : "/"
      const client = clientFor(bridge)
      server.middlewares.use(posix.join(base, CLIENT), (_request, response) => {
        response.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" })
        response.end(client)
      })
      active = true
    },

    transformIndexHtml() {
      if (!active) return []
      const attrs = { type: "module", src: posix.join(base, CLIENT) }
      return [{ tag: "script", attrs, injectTo: "head" as const }]
    },
  }
}
