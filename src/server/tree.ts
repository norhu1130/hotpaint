import { lstatSync, readdirSync, watch, type FSWatcher } from "node:fs"
import { join } from "node:path"

export type Tree = { close: () => void }
type Options = {
  /** `file` is a path inside of the folder, with forward slashes. */
  skip: (file: string) => boolean
  changed: (event: string, file: string) => void
  failed: (error: unknown) => void
}

const isFolder = (path: string) => {
  try {
    return lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

const isGone = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")

/**
 * Watch a folder and all folders in it, each with a watcher of its own.
 * On Linux, the recursive watcher of Node.js holds on to every single file. It loses one that
 * is replaced by a new file, which is how many programs save, and it watches dependencies too.
 */
export function watchTree(top: string, { skip, changed, failed }: Options): Tree {
  const folders = new Map<string, FSWatcher>()
  let told = false
  const drop = (folder: string) => {
    for (const [name, watcher] of folders) {
      if (name !== folder && !name.startsWith(`${folder}/`)) continue
      watcher.close()
      folders.delete(name)
    }
  }
  const add = (folder: string) => {
    const inside = (name: string) => (folder ? `${folder}/${name}` : name)
    try {
      // Watched first and read then, so that a folder made in between is not missed.
      const watcher = watch(join(top, folder), (event, name) => {
        if (!name || skip(inside(name))) return
        const file = inside(name)
        if (event === "rename") {
          // One of the same name can be another folder than before.
          drop(file)
          if (isFolder(join(top, file))) add(file)
        }
        changed(event, file)
      })
      watcher.on("error", failed)
      folders.set(folder, watcher)
      for (const entry of readdirSync(join(top, folder), { withFileTypes: true }))
        if (entry.isDirectory() && !skip(inside(entry.name))) add(inside(entry.name))
    } catch (error) {
      // Deleted again already. Its own folder tells.
      if (folder && isGone(error)) return
      // One that cannot be read, such as that of a database, must not stop the others.
      if (!told) failed(error)
      told = true
    }
  }
  add("")
  return {
    close() {
      for (const watcher of folders.values()) watcher.close()
      folders.clear()
    },
  }
}
