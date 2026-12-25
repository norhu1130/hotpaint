import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs"
import { devNull, tmpdir } from "node:os"
import { join, relative } from "node:path"
import { UserError } from "../cli/project"

function git(root: string, args: string[]): string | null {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error) throw new UserError("Git is needed to get the old version.")
  return result.status === 0 ? result.stdout.trim() : null
}

type Base = {
  /** Short name of the commit. */
  commit: string
  /** The ref it was found from. */
  ref: string
}

/** The commit at which this branch left the other one, or where it stands with open changes. */
export function findBase(root: string, given: string | undefined): Base {
  if (git(root, ["rev-parse", "--show-toplevel"]) === null)
    throw new UserError(
      "This is not a Git repository. Give the addresses of two running versions with --before and --after.",
    )
  const refs = given
    ? [given, `origin/${given}`]
    : [
        git(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]),
        "origin/main",
        "origin/master",
        "main",
        "master",
      ]
  const ref = refs.find(
    (name) => name && git(root, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]) !== null,
  )
  if (!ref)
    throw new UserError(
      given
        ? `Git does not know ${given}. In a shallow clone, fetch it first.`
        : "Cannot tell what to compare with. Name a branch, as in `hotpaint review main`.",
    )
  const commit = git(root, ["merge-base", ref, "HEAD"])
  if (!commit)
    throw new UserError(
      `${ref} and this branch have no common commit here. In a shallow clone, fetch the history first.`,
    )
  const open = git(root, ["status", "--porcelain", "--", "."])
  if (commit === git(root, ["rev-parse", "HEAD"]) && open === "")
    throw new UserError(`Nothing differs from ${ref}.`)
  return { commit: git(root, ["rev-parse", "--short", commit])!, ref }
}

/**
 * The project as it was at a commit, in a temporary folder. The one that is open is not
 * touched. Returns the folder of the app in it.
 */
export function checkOut(root: string, commit: string): { root: string; remove(): void } {
  const top = realpathSync.native(git(root, ["rev-parse", "--show-toplevel"])!)
  const folder = join(
    realpathSync.native(mkdtempSync(join(tmpdir(), "hotpaint-review-"))),
    "before",
  )
  const remove = () => {
    git(root, ["worktree", "remove", "--force", folder])
    rmSync(join(folder, ".."), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    git(root, ["worktree", "prune"])
  }
  // The hooks of the project are meant for its own checkouts.
  const args = ["-c", `core.hooksPath=${devNull}`, "worktree", "add", "--detach", folder, commit]
  if (git(root, args) === null) {
    remove()
    throw new UserError(`Git could not check out ${commit}.`)
  }
  const app = join(folder, relative(top, realpathSync.native(root)))
  if (!existsSync(join(app, "package.json"))) {
    remove()
    throw new UserError(`This app does not exist in ${commit} yet.`)
  }
  // Settings that are kept out of Git on purpose. Without them most apps do not start.
  for (const name of readdirSync(root))
    if (/^\.env(\.|$)/.test(name) && !existsSync(join(app, name)))
      cpSync(join(root, name), join(app, name))
  return { root: app, remove }
}
