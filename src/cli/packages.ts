import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { readText, type PackageJson } from "./project"

type ManagerName = "npm" | "pnpm" | "yarn" | "bun"
export type Manager = {
  name: ManagerName
  /** Files that an install may change, wherever this manager keeps them. */
  files: string[]
}

const LOCKS: Record<ManagerName, string[]> = {
  npm: ["package-lock.json", "npm-shrinkwrap.json"],
  pnpm: ["pnpm-lock.yaml"],
  yarn: ["yarn.lock"],
  bun: ["bun.lock", "bun.lockb"],
}
const NAMES = Object.keys(LOCKS) as ManagerName[]

const parsePackage = (folder: string): (PackageJson & Record<string, unknown>) | null => {
  try {
    return JSON.parse(readText(join(folder, "package.json")) ?? "null")
  } catch {
    return null
  }
}

/** The project, and the folders around it up to its repository. In a workspace the lockfile is there. */
function foldersUpFrom(root: string, home: string): string[] {
  const folders = [root]
  for (let folder = root; !existsSync(join(folder, ".git"));) {
    const parent = dirname(folder)
    if (parent === folder || parent === home) break
    folders.push((folder = parent))
  }
  return folders
}

/** The package manager of this project, or the reason why that cannot be told. */
export function findManager(
  root: string,
  { home = homedir(), agent = process.env.npm_config_user_agent } = {},
): Manager | { problem: string } {
  const folders = foldersUpFrom(root, home)
  const found = (name: ManagerName): Manager | { problem: string } => {
    if (name === "yarn" && folders.some((folder) => existsSync(join(folder, ".pnp.cjs"))))
      return {
        problem:
          "This project uses Yarn Plug'n'Play, which is not supported. It works with `nodeLinker: node-modules` in .yarnrc.yml.",
      }
    const names = [...LOCKS[name], ...(name === "pnpm" ? ["pnpm-workspace.yaml"] : [])]
    return { name, files: folders.flatMap((folder) => names.map((file) => join(folder, file))) }
  }
  for (const folder of folders) {
    const stated = /^(npm|pnpm|yarn|bun)@/.exec(String(parsePackage(folder)?.packageManager))
    if (stated) return found(stated[1] as ManagerName)
    const locked = NAMES.filter((name) =>
      LOCKS[name].some((file) => existsSync(join(folder, file))),
    )
    if (locked.length > 1)
      return {
        problem: `Found lockfiles of ${locked.join(" and ")}. Delete the one you do not use, or set "packageManager" in package.json.`,
      }
    if (locked[0]) return found(locked[0])
  }
  // No lockfile yet: the one that started this command.
  return found(NAMES.find((name) => agent?.startsWith(`${name}/`)) ?? "npm")
}

type Result = { ok: boolean; output: string }

/** Our own environment, without what `npm exec` added to it. */
export function environmentFor(name: ManagerName): NodeJS.ProcessEnv {
  const env = { ...process.env }
  // The other package managers would take npm's settings for theirs.
  if (name !== "npm")
    for (const key of Object.keys(env)) if (key.startsWith("npm_")) delete env[key]
  return env
}

function call(root: string, name: ManagerName, args: string[]): Result {
  const result = spawnSync(name, args, {
    cwd: root,
    env: environmentFor(name),
    encoding: "utf8",
    shell: process.platform === "win32",
  })
  if (result.error) return { ok: false, output: `Could not start ${name}: ${result.error.message}` }
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() }
}

/** pnpm and Yarn 1 want to hear that the root of a workspace is really meant. */
function rootFlag(root: string, name: ManagerName): string[] {
  if (name === "pnpm") return existsSync(join(root, "pnpm-workspace.yaml")) ? ["-w"] : []
  if (name !== "yarn" || !parsePackage(root)?.workspaces) return []
  return call(root, "yarn", ["--version"]).output.startsWith("1.") ? ["-W"] : []
}

export function install(root: string, { name }: Manager, from: string): Result {
  const file = resolve(root, from)
  // Yarn takes a bare path for the name of a package.
  const spec = name === "yarn" && existsSync(file) ? `hotpaint@file:${file}` : from
  const verb = name === "npm" ? ["install", "--save-dev"] : ["add", name === "bun" ? "-d" : "-D"]
  return call(root, name, [...verb, ...rootFlag(root, name), spec])
}

/** Installs exactly what the lockfile says, into a folder without packages. */
export function freshInstall(root: string, { name, files }: Manager): string {
  if (!files.some((file) => existsSync(file))) return `${name} install`
  if (name === "npm") return "npm ci"
  const old = name === "yarn" && call(root, "yarn", ["--version"]).output.startsWith("1.")
  return `${name} install ${name === "yarn" && !old ? "--immutable" : "--frozen-lockfile"}`
}

export function uninstall(root: string, { name }: Manager): Result {
  const verb = name === "npm" ? "uninstall" : "remove"
  return call(root, name, [verb, ...(name === "yarn" ? rootFlag(root, name) : []), "hotpaint"])
}

/** What the user types. */
export const commandsOf = (name: ManagerName) => ({
  install: name === "npm" ? "npm install" : `${name} install`,
  add: { npm: "npm install -D", pnpm: "pnpm add -D", yarn: "yarn add -D", bun: "bun add -d" }[name],
  dev: { npm: "npm run dev", pnpm: "pnpm dev", yarn: "yarn dev", bun: "bun run dev" }[name],
  remove: `${name} ${name === "npm" ? "uninstall" : "remove"} hotpaint`,
  hotpaint: { npm: "npx", pnpm: "pnpm exec", yarn: "yarn", bun: "bunx" }[name] + " hotpaint",
})
