import { createHash } from "node:crypto"
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { repositoryOf } from "./repository"

export type Discovery = {
  v: 1
  run: string
  port: number
  token: string
  pid: number
  /** The app, and the repository around it. An earlier version does not write them. */
  root?: string
  repository?: string | null
}

/**
 * Per-user directory. On Unix the path is fixed instead of following TMPDIR, because an
 * agent sandbox may give the hook a different TMPDIR than the dev server has.
 */
function directory(): string {
  const uid = process.getuid?.()
  return uid === undefined ? join(tmpdir(), "hotpaint") : `/tmp/hotpaint-${uid}`
}

export function discoveryPath(root: string): string {
  const key = createHash("sha256").update(realpathSync.native(root)).digest("hex").slice(0, 32)
  return join(directory(), `${key}.json`)
}

/** The directory must be a real one that belongs to this user and is closed to others. */
function isPrivate(path: string): boolean {
  const stat = lstatSync(path)
  if (process.getuid === undefined) return true
  const own = stat.uid === process.getuid()
  return own && !stat.isSymbolicLink() && (stat.mode & 0o077) === 0
}

export function readDiscovery(root: string): Discovery | null {
  try {
    return readFrom(discoveryPath(root))
  } catch {
    return null
  }
}

/** The apps that run in folders below this one and belong to the same repository. */
export function readBelow(folder: string): Discovery[] {
  try {
    const top = realpathSync.native(folder)
    const isIn = (path: string, around: string) => path === around || path.startsWith(around + sep)
    return readdirSync(directory())
      .filter((name) => name.endsWith(".json"))
      .flatMap((name) => readFrom(join(directory(), name)) ?? [])
      .filter(
        ({ root, repository }) =>
          root &&
          repository &&
          root !== top &&
          isIn(root, top) &&
          isIn(top, repository) &&
          // A server that was killed leaves its record, and the folder can be gone by now.
          existsSync(root),
      )
  } catch {
    return []
  }
}

function readFrom(path: string): Discovery | null {
  try {
    if (!isPrivate(directory()) || !isPrivate(path)) return null
    const value = JSON.parse(readFileSync(path, "utf8")) as Partial<Discovery>
    if (value.v !== 1 || typeof value.run !== "string" || typeof value.token !== "string")
      return null
    if (!Number.isInteger(value.port) || !Number.isInteger(value.pid)) return null
    return value as Discovery
  } catch {
    return null
  }
}

/** The folder of a dead server can be there again, so its record is kept for this long. */
const FORGET = 24 * 60 * 60_000

/** A server that was killed leaves its record, and every hook reads all of them. */
function sweep() {
  for (const name of readdirSync(directory())) {
    if (!name.endsWith(".json")) continue
    const path = join(directory(), name)
    const known = readFrom(path)
    if (!known || isRunning(known.pid)) continue
    const isGone = known.root !== undefined && !existsSync(known.root)
    try {
      if (isGone || Date.now() - lstatSync(path).mtimeMs > FORGET) rmSync(path, { force: true })
    } catch {
      // Another server that starts now was faster.
    }
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // One of another user may not be asked, but it is there.
    return (error as NodeJS.ErrnoException).code !== "ESRCH"
  }
}

/** Publish complete contents in one step. Returns false when a file is already there. */
export function writeDiscovery(root: string, discovery: Discovery): boolean {
  const folder = directory()
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  if (!isPrivate(folder)) {
    if (lstatSync(folder).uid !== process.getuid?.()) throw new Error("unsafe runtime directory")
    chmodSync(folder, 0o700)
  }
  sweep()
  const path = discoveryPath(root)
  const app = realpathSync.native(root)
  const contents = { ...discovery, root: app, repository: repositoryOf(app) }
  const draft = `${path}.${process.pid}.tmp`
  writeFileSync(draft, JSON.stringify(contents), { mode: 0o600 })
  try {
    linkSync(draft, path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false
    throw error
  } finally {
    rmSync(draft, { force: true })
  }
}

export function removeDiscovery(root: string, run: string) {
  if (readDiscovery(root)?.run === run) rmSync(discoveryPath(root), { force: true })
}

/** A pid can be reused, so ask the bridge itself whether this run is alive. */
export async function isLive({ port, run }: Discovery): Promise<boolean> {
  try {
    const response = await fetch(
      `http://127.0.0.1:${port}/v1/health?run=${encodeURIComponent(run)}`,
      { signal: AbortSignal.timeout(500) },
    )
    return response.status === 204
  } catch {
    return false
  }
}

export type Status = {
  /** Pages that are connected. */
  tabs: number
  /** By agent: when one of its hooks last reported. */
  agents: Record<string, number>
}

/** Null when the bridge is of a version that cannot tell. */
export async function readStatus({ port, token }: Discovery): Promise<Status | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/status`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(1000),
    })
    return response.ok ? ((await response.json()) as Status) : null
  } catch {
    return null
  }
}
