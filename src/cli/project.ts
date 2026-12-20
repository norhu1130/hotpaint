import {
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { spawnSync } from "node:child_process"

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
export function writeText(path: string, text: string) {
  if (existsSync(path)) path = realpathSync(path)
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
  if (text === null) throw new UserError("No package.json here. Run this in your Next.js app root.")
  try {
    return JSON.parse(text) as PackageJson
  } catch {
    throw new UserError("package.json is not valid JSON.")
  }
}

/** The app's own Next.js, never a global or downloaded one. */
export function findNext(root: string): { version: string; bin: string } | null {
  try {
    const require = createRequire(join(root, "package.json"))
    const manifest = require.resolve("next/package.json")
    const { version, bin } = JSON.parse(readFileSync(manifest, "utf8")) as {
      version: string
      bin: { next: string }
    }
    return { version, bin: join(dirname(manifest), bin.next) }
  } catch {
    return null
  }
}

/** Plain flags only. Anything a shell would interpret is refused. */
const SAFE_TOKEN = /^[\w@%+=:,./-]+$/

/** Returns the arguments after `next dev`, or null when the script is not a simple one. */
export function parseNextDev(script: string): string[] | null {
  const tokens = script.trim().split(/\s+/)
  if (tokens[0] !== "next" || tokens[1] !== "dev") return null
  return tokens.every((token) => SAFE_TOKEN.test(token)) ? tokens.slice(2) : null
}

export function npm(root: string, args: string[]): { ok: boolean; output: string } {
  const result = spawnSync("npm", args, {
    cwd: root,
    encoding: "utf8",
    shell: process.platform === "win32",
  })
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() }
}
