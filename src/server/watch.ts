import { readdirSync, readFileSync, realpathSync, statSync, watch, type FSWatcher } from "node:fs"
import { basename, extname, isAbsolute, join, relative, sep } from "node:path"
import { linkedPackages } from "./packages"
import { tokenDelta } from "./tokens"

/** Files whose words can show up on the page, translations and articles included. */
export const MARKUP_EXTENSIONS = new Set([
  ".tsx",
  ".jsx",
  ".ts",
  ".js",
  ".mjs",
  ".mdx",
  ".md",
  ".json",
  ".vue",
  ".svelte",
])
/** For developers and agents, such as README.md and AGENTS.md. */
const NOTES = /^[A-Z_-]+\.md$/
/** Settings of tools, some of which an install or a type check rewrites. */
const SETTINGS =
  /^(package|package-lock|npm-shrinkwrap|components|vercel|turbo|[jt]sconfig.*)\.json$/
export const STYLE_EXTENSIONS = new Set([".css", ".scss", ".sass", ".less"])
/** Build output at the top of a package. Further down these are ordinary names, as of a route. */
const OUTPUT_FOLDERS = new Set(["dist", "build", "out", "coverage"])

const MAX_FILE = 512 * 1024
const MAX_TOTAL = 64 * 1024 * 1024
const MAX_FILES = 20_000
/** A file can be emptied first and written then. The page must not be faster than the notice. */
const SETTLE = 4
const REWRITE = 40

/** Null when there is no such file, undefined when its contents are not kept. */
type Content = string | null | undefined

export type FileChange = {
  /** Path from the project with forward slashes. In a shared package it begins with `..`. */
  file: string
  at: number
  kind: "markup" | "style"
  removed: string[]
  added: string[]
}

/** A component of Vue or Svelte without its styles. */
const withoutStyles = (source: string) => source.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")

export const kindOf = (file: string): "markup" | "style" | null => {
  if (SETTINGS.test(basename(file)) || NOTES.test(basename(file))) return null
  const extension = extname(file).toLowerCase()
  if (STYLE_EXTENSIONS.has(extension)) return "style"
  return MARKUP_EXTENSIONS.has(extension) ? "markup" : null
}

/** Dependencies, and the folders that tools hide. */
export const isHidden = (file: string) =>
  file.split("/").some((part) => part === "node_modules" || /^\.[^.]/.test(part))

/** `file` is a path inside of one package. */
const ignored = (file: string) => {
  const slash = file.indexOf("/")
  return isHidden(file) || OUTPUT_FOLDERS.has(slash < 0 ? file : file.slice(0, slash))
}

export type Watch = {
  /** Look at one file now, for a caller that knows of a change before the watcher does. */
  check(path: string): void
  stop(): void
}

/**
 * Watch the UI files of a project, and of the packages it takes from its own workspace, and
 * report how each change differs from the version before.
 * The contents stay in this process. A file that is too large is still reported, without a
 * difference.
 */
export function watchProject(root: string, onChange: (change: FileChange) => void): Watch {
  root = realpathSync(root)
  const known = new Map<string, Content>()
  let total = 0
  const read = (path: string): Content => {
    try {
      const stat = statSync(path)
      if (!stat.isFile()) return null
      if (stat.size > MAX_FILE) return undefined
      return readFileSync(path, "utf8")
    } catch {
      return null
    }
  }
  const remember = (path: string, content: Content) => {
    total -= known.get(path)?.length ?? 0
    const kept = total + (content?.length ?? 0) <= MAX_TOTAL ? content : undefined
    total += kept?.length ?? 0
    known.set(path, kept)
  }
  const scan = (top: string, folder: string) => {
    let entries
    try {
      entries = readdirSync(join(top, folder), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const file = folder ? `${folder}/${entry.name}` : entry.name
      if (ignored(file) || known.size >= MAX_FILES) continue
      const path = join(top, file)
      if (entry.isDirectory()) scan(top, file)
      else if (entry.isFile() && kindOf(file)) remember(path, read(path))
    }
  }

  const timers = new Map<string, NodeJS.Timeout>()
  const check = (path: string, patient = true) => {
    timers.delete(path)
    const kind = kindOf(path)
    if (!kind) return
    const wasKnown = known.has(path)
    const before = known.get(path)
    const after = read(path)
    if (after === "" && before && patient) {
      timers.set(
        path,
        setTimeout(() => check(path, false), REWRITE),
      )
      return
    }
    if (before === after && before !== undefined) return
    // Written and deleted again before anybody looked.
    if (!wasKnown && after === null) return
    remember(path, after)
    // A file seen for the first time has no known past: everything in it counts as new.
    const comparable = after !== undefined && (before !== undefined || !wasKnown)
    const delta = comparable
      ? tokenDelta(before ?? "", after ?? "", /\.mdx?$/i.test(path))
      : { removed: [], added: [] }
    const onlyStyles =
      /\.(vue|svelte)$/i.test(path) &&
      typeof before === "string" &&
      typeof after === "string" &&
      withoutStyles(before) === withoutStyles(after)
    onChange({
      file: relative(root, path).split(sep).join("/"),
      at: Date.now(),
      kind: onlyStyles ? "style" : kind,
      ...delta,
    })
  }
  const watchers: FSWatcher[] = []
  const failed = (error: unknown) => {
    // Without a watcher there are no cues, and the app runs as before.
    const reason = error instanceof Error ? error.message : String(error)
    console.warn(`[hotpaint] Some edits will not be shown, files cannot be watched: ${reason}`)
  }
  const tops = [root, ...linkedPackages(root)]
  for (const top of tops) {
    scan(top, "")
    try {
      const watcher = watch(top, { recursive: true }, (_, name) => {
        if (!name) return
        const file = name.split(sep).join("/")
        if (ignored(file) || !kindOf(file)) return
        const path = join(top, file)
        clearTimeout(timers.get(path))
        timers.set(
          path,
          setTimeout(() => check(path), SETTLE),
        )
      })
      watcher.on("error", failed)
      watchers.push(watcher)
    } catch (error) {
      failed(error)
    }
  }
  return {
    check(path) {
      try {
        path = realpathSync(path)
      } catch {
        // Deleted. The watcher tells.
        return
      }
      const watched = tops.some((top) => {
        const file = relative(top, path).split(sep).join("/")
        return !file.startsWith("../") && !isAbsolute(file) && !ignored(file)
      })
      if (!watched) return
      clearTimeout(timers.get(path))
      check(path)
    },
    stop() {
      for (const watcher of watchers) watcher.close()
      for (const timer of timers.values()) clearTimeout(timer)
    },
  }
}
