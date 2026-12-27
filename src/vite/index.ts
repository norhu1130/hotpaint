import { existsSync, readFileSync } from "node:fs"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import { dirname, join, posix } from "node:path"
import type { Duplex } from "node:stream"
import { closeBridge, openBridge } from "../cli/open"
import type { Bridge } from "../server/bridge"
import { messageOf } from "../shared/errors"

/** The parts of Vite that are used here. Its own types would tie Hotpaint to one version. */
type Config = { root: string; base: string; server?: { cors?: unknown; allowedHosts?: unknown } }
type DevServer = {
  config: Config
  close(): Promise<void>
  httpServer: Pick<Server, "address" | "on" | "listening"> | null
  middlewares: {
    use(
      path: string,
      handler: (request: IncomingMessage, response: ServerResponse, next: () => void) => void,
    ): void
  }
}

const CLIENT = "@hotpaint/client.js"
/** Next to the client, where a page can reach the bridge through the dev server. */
const LIVE = "@hotpaint/live"

/** The script of Vite in every page of a dev server, whoever wrote the HTML of that page. */
const VITE_CLIENT = /vite\/dist\/client\/client\.mjs$/
/** Next to the script of Vite, on the same address and below the same base. */
const LOAD = `\nimport(/* @vite-ignore */ new URL("../${CLIENT}", import.meta.url).href)\n`

/**
 * One bridge for each project. When its config changes, Vite makes the new server before it
 * closes the old one, and both use the same bridge for that moment.
 */
type Shared = { bridge: Promise<Bridge | null>; users: number; others: string[] }
const shared = new Map<string, Shared>()

function acquire(root: string, others: string[]) {
  const entry = shared.get(root) ?? { bridge: openBridge(root, others), users: 0, others }
  shared.set(root, entry)
  if (entry.others.join("\n") !== others.join("\n")) {
    entry.others = others
    entry.bridge = entry.bridge.then((bridge) => {
      bridge?.watchOthers(others)
      return bridge
    })
  }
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

/** Pages on this computer. Vite lets the same ones load its scripts unless it is told otherwise. */
const LOCAL = /^https?:\/\/(?:(?:[^:/]+\.)?localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/

/**
 * With a backend such as Django, Rails or Laravel, the page has another origin than Vite. One
 * that is not local has to be named in `server.cors.origin` or `server.allowedHosts`.
 */
export function pagesOf({ server }: Pick<Config, "server">): (origin: string) => boolean {
  const { cors, allowedHosts } = server ?? {}
  const hosts: unknown[] = Array.isArray(allowedHosts) ? allowedHosts : []
  const isHost = (origin: string) => {
    const name = URL.canParse(origin) ? new URL(origin).hostname : ""
    // As in Vite, a dot at the start stands for the domain and everything below it.
    return hosts.some(
      (host) =>
        typeof host === "string" &&
        name !== "" &&
        (host.startsWith(".") ? `.${name}`.endsWith(host) : name === host),
    )
  }
  const named = typeof cors === "object" && cors !== null && "origin" in cors ? cors.origin : []
  const rules: unknown[] = [LOCAL, named].flat()
  return (origin) =>
    isHost(origin) ||
    rules.some((rule) => (rule instanceof RegExp ? origin.search(rule) >= 0 : rule === origin))
}

/**
 * The client as Next.js would compile it, with the addresses of the bridge filled in. `own` is
 * the one on the dev server, if that has a port.
 */
function clientFor(bridge: Bridge, own: string | null): string {
  // A backend can pass on the scripts of Vite and not its sockets, so its own port comes next.
  const live = `[new URL("live", import.meta.url).href, ${JSON.stringify(own)}]`
  return readFileSync(join(__dirname, "client.js"), "utf8")
    .replaceAll("process.env.NEXT_PUBLIC_HOTPAINT_PORT", JSON.stringify(String(bridge.port)))
    .replaceAll("process.env.NEXT_PUBLIC_HOTPAINT_RUN", JSON.stringify(bridge.run))
    .replaceAll("process.env.NEXT_PUBLIC_HOTPAINT_LIVE", own === null ? "[]" : live)
}

type Options = {
  /** More folders to watch, from the folder of the app, such as the templates of a backend. */
  watch?: string[]
}

/** Loads Hotpaint into the page of a Vite dev server. A production build never sees it. */
export default function hotpaint({ watch = [] }: Options = {}) {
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
      const { bridge: opening, release } = acquire(root, watch)
      let bridge: Bridge | null
      try {
        bridge = await opening
      } catch (error) {
        await release()
        console.warn(`[hotpaint] Off: ${messageOf(error)}`)
        return
      }
      if (!bridge) return release()
      // A server that never listened does not tell its end, as when a script loads a module.
      const close = server.close.bind(server)
      server.close = async () => {
        const closing = close()
        await release()
        return closing
      }
      base = config.base.startsWith("/") ? config.base : "/"
      const live = posix.join(base, LIVE)
      const isPage = pagesOf(config)
      bridge.allowPages(isPage)
      if (httpServer) {
        httpServer.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
          if (request.url?.split("?")[0] === live) bridge.connect(request, socket, head)
        })
        const meet = () => {
          const address = httpServer.address()
          if (address && typeof address === "object") bridge.setAppPort(address.port)
        }
        if (httpServer.listening) meet()
        httpServer.on("listening", meet)
        httpServer.on("close", () => void release())
      } else stop = release

      server.middlewares.use(posix.join(base, CLIENT), (request, response) => {
        const { localPort } = request.socket
        // Inside of another server Vite has no port of its own.
        if (!httpServer && localPort) bridge.setAppPort(localPort)
        const protocol = "encrypted" in request.socket ? "https" : "http"
        const own = httpServer && `${protocol}://localhost:${localPort}${live}`
        // Vite 6 adds this only after the plugins had their turn.
        const { origin } = request.headers
        if (origin && isPage(origin)) {
          response.setHeader("access-control-allow-origin", origin)
          response.setHeader("vary", "Origin")
        }
        response.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" })
        response.end(clientFor(bridge, own))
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

/** Adds the plugin to whatever a config file exports: an object, a promise or a function. */
hotpaint.wrap = <T>(config: T, options?: Options): T => {
  const add = (found: unknown): unknown => {
    if (found instanceof Promise) return found.then(add)
    const { plugins, ...rest } = (found ?? {}) as { plugins?: unknown }
    return { ...rest, plugins: [hotpaint(options), plugins] }
  }
  if (typeof config !== "function") return add(config) as T
  return ((...args: unknown[]) => add(config(...args))) as T
}
