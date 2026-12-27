import {
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, join } from "node:path"

/** A condition the user can act on. Printed without a stack trace. */
export class UserError extends Error {}

export type PackageJson = {
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

export function readText(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null
}

/** Replace a file in one step and keep its permissions. A link keeps pointing at its file. */
export function writeText(path: string, text: string | Buffer) {
  if (existsSync(path)) path = realpathSync.native(path)
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o644
  const draft = join(dirname(path), `.${process.pid}.hotpaint.tmp`)
  try {
    writeFileSync(draft, text, { mode })
    renameSync(draft, path)
  } finally {
    rmSync(draft, { force: true })
  }
}

export function readPackage(root: string): PackageJson {
  const text = readText(join(root, "package.json"))
  if (text === null)
    throw new UserError("No package.json here. Run this in the folder of your app.")
  try {
    return JSON.parse(text) as PackageJson
  } catch {
    throw new UserError("package.json is not valid JSON.")
  }
}

/** A package as the app itself finds it, never a global or downloaded one. */
export function findPackage(
  root: string,
  name: string,
  command = name,
): { version: string; bin: string } | null {
  try {
    const require = createRequire(join(root, "package.json"))
    const manifest = require.resolve(`${name}/package.json`)
    const { version, bin } = JSON.parse(readFileSync(manifest, "utf8")) as {
      version: string
      bin: Record<string, string>
    }
    return { version, bin: join(dirname(manifest), bin[command]!) }
  } catch {
    return null
  }
}

const WRAPPER = "hotpaint dev -- "

/** Where a command can begin: first, behind another one, in quotes or behind `--`. */
const BEGIN = /(?:^|&&|\|\||[;&|(]|(?:^|\s)(?:--\s|["']))\s*/
/** What can stand between that place and the command: settings, with or without a program for them. */
const BEFORE = new RegExp(
  `${BEGIN.source}(?:npx\\s+|(?:cross-env\\s+)?(?:\\w+=(?:"[^"]*"|'[^']*'|[^\\s"'&|;()]*)\\s+)*)$`,
)

type NextDev = {
  /** The script without and with Hotpaint. */
  plain: string
  managed: string
  isManaged: boolean
  /** What stands behind `next dev`, up to the end of that command. */
  args: string[]
}

/** The one place in a script that starts Next.js, or null when that is not clear. */
export function findNextDev(script: string): NextDev | null {
  const [found, second] = script.matchAll(/(hotpaint dev -- )?\bnext\s+dev(?![\w:./-])/g)
  if (!found || second) return null
  const before = script.slice(0, found.index)
  // In another folder there is another app.
  if (!BEFORE.test(before) || /(?:^|[\s;&|("'])(?:cd|pushd)\s/.test(before)) return null
  const isManaged = found[1] !== undefined
  const next = script.slice(found.index + (found[1]?.length ?? 0))
  const rest = /^next\s+dev([^&|;"')]*)/.exec(next)![1]!
  return {
    plain: before + next,
    managed: before + WRAPPER + next,
    isManaged,
    // Where the output goes is not an argument.
    args: rest
      .replace(/(\s\d)?[<>]+\s*\S*/g, " ")
      .split(/\s+/)
      .filter(Boolean),
  }
}

export function removeIfEmpty(folder: string) {
  try {
    if (existsSync(folder)) rmdirSync(folder)
  } catch {
    // Not empty: it belongs to the user now.
  }
}

/** The folders on the way to a file, the deepest first. The one it starts from is left out. */
export function parentsOf(file: string): string[] {
  const folders: string[] = []
  for (let folder = dirname(file); !/^\.{1,2}$/.test(basename(folder)); folder = dirname(folder))
    folders.push(folder)
  return folders
}
