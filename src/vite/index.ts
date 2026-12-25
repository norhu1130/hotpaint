import { existsSync, readFileSync } from "node:fs"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import { dirname, join, posix } from "node:path"
import { closeBridge, openBridge } from "../cli/open"
import type { Bridge } from "../server/bridge"
import { messageOf } from "../shared/errors"

/** The parts of Vite that are used here. Its own types would tie Hotpaint to one version. */
type Config = { root: string; base: string }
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

/** The script of Vite in every page of a dev server, whoever wrote the HTML of that page. */
const VITE_CLIENT = /vite\/dist\/client\/client\.mjs$/
/** Next to the script of Vite, on the same address and below the same base. */
const LOAD = `\nimport(/* @vite-ignore */ new URL("../${CLIENT}", import.meta.url).href)\n`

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

/**
 * The folder with the package.json of the app, where agents and `hotpaint` work. The root of
 * Vite can be a folder in it, and its config can be anywhere.
 */
function appFolder(root: string): string {
  for (let folder = root; ; folder = dirname(folder)) {
    if (existsSync(join(folder, "package.json"))) return folder
    if (dirname(folder) === folder) return root
  }
}

/** The client as Next.js would compile it, with the address of the bridge filled in. */
function clientFor(bridge: Bridge): string {
  return readFileSync(join(__dirname, "client.js"), "utf8")
    .replaceAll("process.env.NEXT_PUBLIC_HOTPAINT_PORT", JSON.stringify(String(bridge.port)))
    .replaceAll("process.env.NEXT_PUBLIC_HOTPAINT_RUN", JSON.stringify(bridge.run))
}

/** Loads Hotpaint into the page of a Vite dev server. A production build never sees it. */
export default function hotpaint() {
  /** Set while the dev server runs with a bridge. */
  let active: Bridge | null = null
  let base = "/"
  /** Inside of another server there is no server of its own whose end could be waited for. */
  let stop: (() => Promise<void>) | null = null
  return {
    name: "hotpaint",
    apply: "serve" as const,

    async configureServer(server: DevServer) {
      const { config, httpServer } = server
      // Vitest starts a server with the same config.
      if (process.env.VITEST) return
      const root = appFolder(config.root)
      const { bridge: opening, release } = acquire(root)
      let bridge: Bridge | null
      try {
        bridge = await opening
      } catch (error) {
        await release()
        console.warn(`[hotpaint] Off: ${messageOf(error)}`)
        return
      }
      if (!bridge) return release()
      if (httpServer) {
        const meet = () => {
          const address = httpServer.address()
          if (address && typeof address === "object") bridge.setAppPort(address.port)
        }
        if (httpServer.listening) meet()
        httpServer.on("listening", meet)
        httpServer.on("close", () => void release())
      } else stop = release

      base = config.base.startsWith("/") ? config.base : "/"
      const client = clientFor(bridge)
      server.middlewares.use(posix.join(base, CLIENT), (request, response) => {
        // Inside of another server Vite has no port of its own.
        if (!httpServer && request.socket.localPort) bridge.setAppPort(request.socket.localPort)
        response.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" })
        response.end(client)
      })
      active = bridge
    },

    closeBundle: () => stop?.(),

    /**
     * Vite is about to update the page and waits for this. The page has to hear of the edit
     * first, or the new look shows for a moment before the cue begins with the old one.
     */
    async handleHotUpdate({ file, read }: { file: string; read: () => string | Promise<string> }) {
      if (!active) return
      // Waits until an editor that empties a file first has written it.
      try {
        await read()
      } catch {
        return
      }
      active.check(file)
    },

    /** For pages that are rendered on a server, which `transformIndexHtml` never sees. */
    transform(code: string, id: string) {
      if (!active || !VITE_CLIENT.test(id)) return null
      return { code: code + LOAD, map: null }
    },

    transformIndexHtml() {
      if (!active) return []
      const attrs = { type: "module", src: posix.join(base, CLIENT) }
      return [{ tag: "script", attrs, injectTo: "head" as const }]
    },
  }
}
