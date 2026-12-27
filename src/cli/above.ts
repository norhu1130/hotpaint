import { homedir } from "node:os"
import { join, relative, sep } from "node:path"
import { repositoryOf } from "../server/repository"
import { appsIn, TARGETS, targetsFor, type Target } from "./agents"
import { hookState } from "./managed"
import { readText } from "./project"

/** Hooks that are read by an agent which is started at the top of the repository of an app. */
export type Above = {
  id: string
  /** What `init` puts there. The path is relative to the app. */
  target: Target
  /** What belongs there without this app, or null when it was the only one. */
  without: Target | null
  /** The app as the hooks name it, and the folders of the others. */
  app: string
  others: string[]
}

/**
 * An agent reads only the hooks of the folder in which it is started, and in a repository with
 * several apps that is usually the top. Nothing when the app is there itself.
 */
export function targetsAbove(root: string, home = homedir()): Above[] {
  const top = repositoryOf(root)
  // Hooks in the home folder would run for every project.
  if (top === null || top === root || top === home) return []
  const app = relative(top, root).split(sep).join("/")
  // The path becomes part of a shell command.
  if (!/^[\w@.+/-]+$/.test(app)) return []
  const above = (target: Target) => ({ ...target, file: join(relative(root, top), target.file) })

  return TARGETS.map((plain) => {
    const { id, file } = plain
    const text = readText(join(top, file))
    // The top is an app as well. Its own hooks find the apps below.
    if (hookState(plain, text) === "ready")
      return { id, target: above(plain), without: above(plain), app, others: [] }
    const at = (apps: string[]) => above(targetsFor(apps).find((target) => target.id === id)!)
    const others = appsIn(text ?? "").filter((other) => other !== app)
    return {
      id,
      target: at([...others, app].toSorted()),
      without: others.length === 0 ? null : at(others),
      app,
      others: others.map((other) => join(top, other)),
    }
  })
}
