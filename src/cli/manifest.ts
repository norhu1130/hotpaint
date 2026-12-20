import { mkdirSync, rmdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { readText, writeText } from "./project"

/** What `init` changed and still owns. Lives in an ignored folder inside the project. */
export type Manifest = {
  v: 1
  script?: { previous: string; managed: string }
  client?: { file: string; created: boolean }
  hooks?: { created: boolean; createdFolder: boolean; createdKeys: string[] }
  dependency?: { spec: string }
}

const folder = (root: string) => join(root, ".hotpaint")

export function readManifest(root: string): Manifest | null {
  try {
    const value = JSON.parse(readText(join(folder(root), "manifest.json")) ?? "null") as Manifest
    return value?.v === 1 ? value : null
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
