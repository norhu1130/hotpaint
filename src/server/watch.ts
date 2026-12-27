import { existsSync, readdirSync, readFileSync, realpathSync, statSync, watch } from "node:fs"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { messageOf } from "../shared/errors"
import { ignored, kindOf } from "./files"
import { linkedPackages } from "./packages"
import { dialectOf, tokenDelta } from "./tokens"
import { watchTree, type Tree } from "./tree"

const MAX_FILE = 8 * 1024 * 1024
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

/** Whether an edit of a component changed nothing but its styles. */
const isOnlyStyles = (path: string, before: Content, after: Content) =>
  /\.(vue|svelte)$/i.test(path) &&
  typeof before === "string" &&
  typeof after === "string" &&
  withoutStyles(before) === withoutStyles(after)

function read(path: string): Content {
  try {
    const stat = statSync(path)
    if (!stat.isFile()) return null
    if (stat.size > MAX_FILE) return undefined
    return readFileSync(path, "utf8")
  } catch {
    return null
  }
}

/** The UI files in a folder of a package, as paths inside of the package. */
function* uiFiles(top: string, folder = ""): Generator<string> {
  let entries
  try {
    entries = readdirSync(join(top, folder), { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const file = folder ? `${folder}/${entry.name}` : entry.name
    if (ignored(file)) continue
    if (entry.isDirectory()) yield* uiFiles(top, file)
    else if (entry.isFile() && kindOf(file)) yield file
  }
}

/** The files as they were before, up to a limit for all of them together. */
class Contents {
  private known = new Map<string, Content>()
  private total = 0

  has(path: string): boolean {
    return this.known.has(path)
  }

  get(path: string): Content {
    return this.known.get(path)
  }

  set(path: string, content: Content) {
    this.total -= this.known.get(path)?.length ?? 0
    const kept = this.total + (content?.length ?? 0) <= MAX_TOTAL ? content : undefined
    this.total += kept?.length ?? 0
    this.known.set(path, kept)
  }

  /** Read every UI file of a package. */
  scan(top: string) {
    for (const file of uiFiles(top)) {
      if (this.known.size >= MAX_FILES) return
      this.set(join(top, file), read(join(top, file)))
    }
  }

  /** The files known in a folder. */
  within(folder: string): string[] {
    return [...this.known.keys()].filter((path) => path.startsWith(folder + sep))
  }
}

const isInside = (outer: string, inner: string) => (inner + sep).startsWith(outer + sep)

export type Watch = {
  /** Look at one file now, for a caller that knows of a change before the watcher does. */
  check: (path: string) => void
  stop: () => void
}

/**
 * Watch the UI files of a project, and of the packages it takes from its own workspace, and
 * report how each change differs from the version before.
 * `others` are more folders, such as the templates of a backend.
 * The contents stay in this process. A file that is too large is still reported, without a
 * difference.
 */
export function watchProject(
  project: string,
  onChange: (change: FileChange) => void,
  others: string[] = [],
): Watch {
  const root = realpathSync.native(project)
  const contents = new Contents()
  const timers = new Map<string, NodeJS.Timeout>()
  /** Look at a file after a moment, in place of a look that was planned before. */
  const plan = (path: string, delay: number, patient: boolean) => {
    clearTimeout(timers.get(path))
    timers.set(
      path,
      setTimeout(() => check(path, patient), delay),
    )
  }
  const check = (path: string, patient: boolean) => {
    timers.delete(path)
    const kind = kindOf(path)
    if (!kind) return
    const wasKnown = contents.has(path)
    const before = contents.get(path)
    const after = read(path)
    if (after === "" && before && patient) return plan(path, REWRITE, false)
    if (before === after && before !== undefined) return
    // Written and deleted again before anybody looked.
    if (!wasKnown && after === null) return
    contents.set(path, after)
    // A file seen for the first time has no known past: everything in it counts as new.
    const comparable = after !== undefined && (before !== undefined || !wasKnown)
    const delta = comparable
      ? tokenDelta(before ?? "", after ?? "", dialectOf(path))
      : { removed: [], added: [] }
    onChange({
      file: relative(root, path).split(sep).join("/"),
      at: Date.now(),
      kind: isOnlyStyles(path, before, after) ? "style" : kind,
      ...delta,
    })
  }

  const watchers: Tree[] = []
  const failed = (error: unknown) => {
    // Without a watcher there are no cues, and the app runs as before.
    const reason = messageOf(error)
    console.warn(`[hotpaint] Some edits will not be shown, files cannot be watched: ${reason}`)
  }
  const tops = [root, ...linkedPackages(root)]
  for (const folder of others) {
    const path = resolve(root, folder)
    if (!existsSync(path)) {
      console.warn(`[hotpaint] Not watched, because there is no such folder: ${folder}`)
      continue
    }
    const top = realpathSync.native(path)
    // One in another that is watched would report every change twice.
    if (!tops.some((known) => isInside(known, top) || isInside(top, known))) tops.push(top)
    else console.warn(`[hotpaint] Not watched on its own, it overlaps the app: ${folder}`)
  }
  for (const top of tops) {
    contents.scan(top)
    const changed = (event: string, file: string) => {
      if (ignored(file)) return
      const path = join(top, file)
      if (kindOf(file)) return plan(path, SETTLE, true)
      if (event !== "rename") return
      // A folder that came or went. The system says nothing about the files in it.
      const inside = [...uiFiles(top, file)].map((name) => join(top, name))
      for (const each of new Set([...contents.within(path), ...inside])) plan(each, SETTLE, true)
    }
    if (process.platform === "linux") {
      watchers.push(watchTree(top, { skip: ignored, changed, failed }))
      continue
    }
    try {
      const watcher = watch(top, { recursive: true }, (event, name) => {
        if (name) changed(event, name.split(sep).join("/"))
      })
      watcher.on("error", failed)
      watchers.push(watcher)
    } catch (error) {
      failed(error)
    }
  }
  return {
    check(asked) {
      let path: string
      try {
        path = realpathSync.native(asked)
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
      check(path, true)
    },
    stop() {
      for (const watcher of watchers) watcher.close()
      for (const timer of timers.values()) clearTimeout(timer)
    },
  }
}
