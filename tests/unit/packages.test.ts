import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { describe, expect, test } from "vitest"
import { findManager } from "../../src/cli/packages"

function project(files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hotpaint-packages-")))
  for (const [file, text] of Object.entries({ ".git/HEAD": "", ...files })) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  return root
}
const nameIn = (root: string, options = {}) => {
  const manager = findManager(root, { agent: undefined, ...options })
  return "problem" in manager ? manager.problem : manager.name
}

describe("package manager", () => {
  test("is told by the lockfile", () => {
    for (const [file, name] of [
      ["package-lock.json", "npm"],
      ["pnpm-lock.yaml", "pnpm"],
      ["yarn.lock", "yarn"],
      ["bun.lock", "bun"],
      ["bun.lockb", "bun"],
    ] as const)
      expect(nameIn(project({ [file]: "" }))).toBe(name)
  })
  test("is found at the root of a workspace, and not beyond the repository", () => {
    const root = project({ "pnpm-lock.yaml": "", "apps/web/package.json": "{}" })
    const manager = findManager(join(root, "apps/web"))
    expect(manager).toMatchObject({ name: "pnpm" })
    expect("files" in manager && manager.files).toContain(join(root, "pnpm-lock.yaml"))
    const outer = project({ "yarn.lock": "", "inner/.git/HEAD": "", "inner/package.json": "{}" })
    expect(nameIn(join(outer, "inner"))).toBe("npm")
  })
  test("a lockfile in the home folder says nothing", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "hotpaint-home-")))
    writeFileSync(join(home, "yarn.lock"), "")
    mkdirSync(join(home, "app"))
    expect(nameIn(join(home, "app"), { home })).toBe("npm")
  })
  test("the packageManager field settles two lockfiles, which are refused otherwise", () => {
    const locks = { "package-lock.json": "", "pnpm-lock.yaml": "" }
    expect(nameIn(project(locks))).toContain("lockfiles of npm and pnpm")
    const stated = { ...locks, "package.json": '{ "packageManager": "pnpm@10.0.0" }' }
    expect(nameIn(project(stated))).toBe("pnpm")
  })
  test("without a lockfile it is the one that runs the command", () => {
    expect(nameIn(project({}), { agent: "bun/1.3.10 npm/? node/v24" })).toBe("bun")
    expect(nameIn(project({}))).toBe("npm")
  })
  test("Yarn Plug'n'Play is refused", () => {
    expect(nameIn(project({ "yarn.lock": "", ".pnp.cjs": "" }))).toContain("Plug'n'Play")
  })
})
