import { readdirSync, readFileSync, statSync, watch, type FSWatcher } from "node:fs"
import { extname, join, sep } from "node:path"
import { tokenDelta } from "./tokens"

export const MARKUP_EXTENSIONS = new Set([".tsx", ".jsx", ".ts", ".js", ".mjs", ".mdx"])
export const STYLE_EXTENSIONS = new Set([".css", ".scss", ".sass", ".less"])
export const IGNORED_FOLDERS = new Set([
  "node_modules",
  ".next",
  ".git",
  ".hotpaint",
  ".claude",
  "dist",
  "build",
  "out",
  "coverage",
])

const MAX_FILE = 512 * 1024
const MAX_TOTAL = 64 * 1024 * 1024
const MAX_FILES = 20_000
/** Editors and formatters write a file in several steps. */
const SETTLE = 15

export type FileChange = {
  /** Project-relative path with forward slashes. */
  file: string
  at: number
  kind: "markup" | "style"
  removed: string[]
  added: string[]
}

export const kindOf = (file: string): "markup" | "style" | null => {
  const extension = extname(file).toLowerCase()
  if (STYLE_EXTENSIONS.has(extension)) return "style"
  return MARKUP_EXTENSIONS.has(extension) ? "markup" : null
}

const ignored = (file: string) =>
  file
    .split("/")
    .some((part) => IGNORED_FOLDERS.has(part) || (part.startsWith(".") && part.length > 1))

/**
 * Watch the UI files of a project and report how each change differs from the version before.
 * The contents stay in this process. A file that is too large is still reported, without a
 * difference.
 */
export function watchProject(root: string, onChange: (change: FileChange) => void): () => void {
  const known = new Map<string, string | null>()
  let total = 0
  const read = (file: string): string | null => {
    try {
      const path = join(root, file)
      const stat = statSync(path)
      if (!stat.isFile() || stat.size > MAX_FILE) return null
      return readFileSync(path, "utf8")
    } catch {
      return null
    }
  }
  const remember = (file: string, content: string | null) => {
    total += (content?.length ?? 0) - (known.get(file)?.length ?? 0)
    known.set(file, total > MAX_TOTAL ? null : content)
  }
  const scan = (folder: string) => {
    let entries
    try {
      entries = readdirSync(join(root, folder), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const file = folder ? `${folder}/${entry.name}` : entry.name
      if (ignored(file) || known.size >= MAX_FILES) continue
      if (entry.isDirectory()) scan(file)
      else if (entry.isFile() && kindOf(file)) remember(file, read(file))
    }
  }
  scan("")

  const timers = new Map<string, NodeJS.Timeout>()
  const check = (file: string) => {
    timers.delete(file)
    const kind = kindOf(file)
    if (!kind) return
    const before = known.get(file)
    const after = read(file)
    if (before === after && known.has(file)) return
    remember(file, after)
    // A file seen for the first time has no known past: everything in it counts as new.
    const delta = tokenDelta(before ?? "", after ?? "")
    onChange({ file, at: Date.now(), kind, ...delta })
  }
  let watcher: FSWatcher | null = null
  try {
    watcher = watch(root, { recursive: true }, (_, name) => {
      if (!name) return
      const file = name.split(sep).join("/")
      if (ignored(file) || !kindOf(file)) return
      clearTimeout(timers.get(file))
      timers.set(
        file,
        setTimeout(() => check(file), SETTLE),
      )
    })
    watcher.on("error", () => {})
  } catch {
    // Without a watcher there are no cues, and the app runs as before.
  }
  return () => {
    watcher?.close()
    for (const timer of timers.values()) clearTimeout(timer)
  }
}
