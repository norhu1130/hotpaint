import { mkdirSync, rmdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { readText, writeText } from "./project"

type HookRecord = {
  /** The file did not exist before. */
  created: boolean
  /** Folders that were made for it, the deepest first. */
  folders: string[]
  createdKeys: string[]
}
/** Version 0.1.0 knew Claude Code only. */
type Former = { hooks?: { created: boolean; createdFolder: boolean; createdKeys: string[] } }

/** What `init` changed and still owns. Lives in an ignored folder inside the project. */
export type Manifest = {
  v: 1
  script?: { previous: string; managed: string }
  client?: { file: string; created: boolean }
  /** By agent: what was made for its hooks. */
  agents?: Record<string, HookRecord>
  /** The same for the hooks at the top of the repository. */
  above?: Record<string, HookRecord>
  dependency?: { spec: string }
}

const folder = (root: string) => join(root, ".hotpaint")

export function readManifest(root: string): Manifest | null {
  try {
    const value = JSON.parse(readText(join(folder(root), "manifest.json")) ?? "null") as Manifest &
      Former
    if (value?.v !== 1) return null
    const { hooks, ...manifest } = value
    if (hooks) {
      const { created, createdFolder, createdKeys } = hooks
      const claude = { created, folders: createdFolder ? [".claude"] : [], createdKeys }
      manifest.agents = { claude, ...manifest.agents }
    }
    return manifest
  } catch {
    return null
  }
}

export function writeManifest(root: string, manifest: Manifest) {
  mkdirSync(folder(root), { recursive: true })
  writeText(join(folder(root), ".gitignore"), "*\n")
  writeText(join(folder(root), "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
}

export function deleteManifest(root: string) {
  for (const name of ["manifest.json", ".gitignore"])
    rmSync(join(folder(root), name), { force: true })
  try {
    rmdirSync(folder(root))
  } catch {
    // Something else lives in there now, or it is already gone.
  }
}
