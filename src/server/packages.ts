import { existsSync, readFileSync, realpathSync } from "node:fs"
import { dirname, join, relative, sep } from "node:path"

const MAX_PACKAGES = 100

const dependenciesOf = (folder: string): string[] => {
  try {
    const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as Record<
      string,
      Record<string, string> | undefined
    >
    return ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap(
      (kind) => Object.keys(manifest[kind] ?? {}),
    )
  } catch {
    return []
  }
}

/** Where a package is installed for the code in `folder`, with links resolved. */
function locate(folder: string, name: string): string | null {
  for (let at = folder; ; at = dirname(at)) {
    const path = join(at, "node_modules", name)
    if (existsSync(path)) return realpathSync.native(path)
    if (dirname(at) === at) return null
  }
}

/**
 * The packages an app takes from its own workspace, also through each other. A package manager
 * links them into `node_modules`, so they are the ones whose real folder is outside of it.
 */
export function linkedPackages(root: string): string[] {
  const top = realpathSync.native(root)
  const found = new Set<string>()
  const queue = [top]
  for (let folder = queue.shift(); folder !== undefined; folder = queue.shift())
    for (const name of dependenciesOf(folder)) {
      const real = locate(folder, name)
      if (!real || found.has(real) || found.size >= MAX_PACKAGES) continue
      if (real.split(sep).includes("node_modules")) continue
      // A package around the app would bring in everything else that is there.
      const inside = relative(real, top)
      if (inside === "" || !inside.startsWith("..")) continue
      found.add(real)
      queue.push(real)
    }
  // What is inside the app is watched with it.
  return [...found].filter((folder) => relative(top, folder).startsWith(".."))
}
