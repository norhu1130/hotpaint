import { request } from "node:http"
import { dirname } from "node:path"
import { readBelow, readDiscovery, type Discovery } from "../server/discovery"
import type { HookV2 } from "../shared/protocol"

/** A dev server that compiles can be this slow to answer. The hook itself ends soon after. */
const REQUEST_TIMEOUT = 1200

export type App = { root: string; discovery: Discovery }

/**
 * The running apps that an agent can be working on. The first folder is the one it was started
 * in: when that is the top of a repository, its apps are in folders below.
 */
export function findApps(folders: (string | undefined)[]): App[] {
  const around = findAround(folders)
  const start = folders.find(Boolean)
  const below = start === undefined ? [] : readBelow(start)
  return [
    ...(around ? [around] : []),
    ...below
      .filter(({ run }) => run !== around?.discovery.run)
      .map((discovery) => ({ root: discovery.root!, discovery })),
  ]
}

/** The running app in one of these folders, or in a folder around it. */
function findAround(folders: (string | undefined)[]): App | null {
  for (const folder of folders)
    for (let root = folder; root; root = dirname(root)) {
      const discovery = readDiscovery(root)
      if (discovery) return { root, discovery }
      if (dirname(root) === root) break
    }
  return null
}

export function deliver({ port, token }: Discovery, event: HookV2): Promise<void> {
  const body = JSON.stringify(event)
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
