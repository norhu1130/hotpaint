import { request } from "node:http"
import { dirname } from "node:path"
import { readDiscovery, type Discovery } from "../server/discovery"
import type { HookV2 } from "../shared/protocol"

const REQUEST_TIMEOUT = 400

/** The running app in one of these folders, or in a folder around it. */
export function findApp(
  folders: (string | undefined)[],
): { root: string; discovery: Discovery } | null {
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
