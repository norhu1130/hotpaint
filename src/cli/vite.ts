import { existsSync } from "node:fs"
import { join } from "node:path"
import type { Removal } from "./managed"

/** Finds and edits the config of Vite. Whatever does not look familiar is left alone. */

const FILES = ["ts", "mts", "js", "mjs"].map((extension) => `vite.config.${extension}`)

export const viteConfigs = (root: string) => FILES.filter((file) => existsSync(join(root, file)))

const IMPORT = /^import hotpaint from (["'])hotpaint\/vite\1;?\r?\n/m
const CALL = /\bhotpaint\(\),?\s*/

const hasVitePlugin = (text: string) => /hotpaint/.test(text)
/** Both parts are there, as `init` or a person wrote them. */
export const isViteReady = (text: string) => IMPORT.test(text) && CALL.test(text)

/** Where the text goes on after a string, a comment or a template that begins at `index`. */
function skip(text: string, index: number): number {
  const two = text.slice(index, index + 2)
  if (two === "//" || two === "/*") {
    const end = text.indexOf(two === "//" ? "\n" : "*/", index + 2)
    return end < 0 ? text.length : end + (two === "//" ? 1 : 2)
  }
  const quote = text[index]!
  if (!`"'\``.includes(quote)) return index
  for (let at = index + 1; at < text.length; at++) {
    if (text[at] === "\\") at++
    else if (text[at] === quote) return at + 1
  }
  return text.length
}

/** The object that a config exports: the place behind its brace. Null when there is no single one. */
export function exportedObject(text: string, helper: string): number | null {
  const pattern = new RegExp(`^export default (?:${helper}\\(\\s*)?\\{`, "gm")
  const [first, second] = text.matchAll(pattern)
  return first && !second ? first.index + first[0].length : null
}

/**
 * Just behind the bracket of a list in the object whose contents begin at `start`. Null when
 * there is none, and `unclear` when it is written in a way that is not understood.
 */
export function listIn(text: string, start: number, name: string): number | "unclear" | null {
  let depth = 1
  let found: number | null = null
  for (let at = start; at < text.length;) {
    const next = skip(text, at)
    if (next !== at) {
      at = next
      continue
    }
    const char = text[at]!
    if ("{[(".includes(char)) depth++
    else if ("}])".includes(char) && --depth === 0) return found
    else if (depth === 1 && /[\s,{]/.test(text[at - 1]!)) {
      const key = new RegExp(`^${name}\\b\\s*(:\\s*\\[)?`).exec(text.slice(at))
      if (key) {
        // A second list would win over the first.
        if (found !== null || !key[1]) return "unclear"
        found = at + key[0].length
        at = found - 1
        continue
      }
    }
    at++
  }
  return "unclear"
}

/** Puts an entry first into a list, in the style of the file: one a line or all in one. */
export function putFirst(text: string, list: number, entry: string): string {
  const space = /^\s*/.exec(text.slice(list))![0]
  const lines = space.includes("\n")
  if (text[list + space.length] === "]") return text.slice(0, list) + entry + text.slice(list)
  const at = lines ? list : list + space.length
  return `${text.slice(0, at)}${lines ? space : ""}${entry},${lines ? "" : " "}${text.slice(at)}`
}

/** The config with the plugin in it, or null when that cannot be done safely. */
export function addVitePlugin(text: string): string | null {
  const object = exportedObject(text, "defineConfig")
  const list = object === null ? null : listIn(text, object, "plugins")
  const first = /^import .*$/m.exec(text)
  if (typeof list !== "number" || !first || first.index > list) return null
  const quote = first[0].includes("'") ? "'" : '"'
  const end = `${/;\s*$/.test(first[0]) ? ";" : ""}${text.includes("\r\n") ? "\r\n" : "\n"}`
  const line = `import hotpaint from ${quote}hotpaint/vite${quote}${end}`
  const config = putFirst(text, list, "hotpaint()")
  return config.slice(0, first.index) + line + config.slice(first.index)
}

export function removeVitePlugin(text: string): Removal {
  if (!hasVitePlugin(text)) return { text, state: "absent" }
  const rest = text.replace(IMPORT, "").replace(CALL, "")
  return hasVitePlugin(rest) ? { text, state: "conflict" } : { text: rest, state: "removed" }
}
