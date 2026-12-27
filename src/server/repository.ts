import { existsSync } from "node:fs"
import { dirname, join } from "node:path"

/** The Git repository or worktree that a folder is in, or null. */
export function repositoryOf(folder: string): string | null {
  for (let at = folder; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at
    if (dirname(at) === at) return null
  }
}
