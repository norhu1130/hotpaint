import { existsSync } from "node:fs"
import { join } from "node:path"
import type { Removal } from "./managed"

/** Finds and edits the config of Vite. Whatever does not look familiar is left alone. */

const FILES = ["ts", "mts", "js", "mjs"].map((extension) => `vite.config.${extension}`)

export const viteConfigs = (root: string) => FILES.filter((file) => existsSync(join(root, file)))

const IMPORT = /^import hotpaint from (["'])hotpaint\/vite\1;?\r?\n/m
const CALL = /\bhotpaint\(\),?\s*/

export const hasVitePlugin = (text: string) => /hotpaint/.test(text)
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

/** Just behind the bracket of the list of plugins of the exported object, or null. */
function pluginList(text: string): number | null {
  const exported = [...text.matchAll(/^export default (?:defineConfig\(\s*)?\{/gm)]
  if (exported.length !== 1) return null
  let depth = 0
  let found: number | null = null
  for (let at = exported[0]!.index + exported[0]![0].length - 1; at < text.length;) {
    const next = skip(text, at)
    if (next !== at) {
      at = next
      continue
    }
    const char = text[at]!
    if ("{[(".includes(char)) depth++
    else if ("}])".includes(char) && --depth === 0) return found
    else if (depth === 1 && /[\s,{]/.test(text[at - 1]!)) {
      const key = /^plugins\s*:\s*\[/.exec(text.slice(at))
      if (key) {
        // A second list would win over the first.
        if (found !== null) return null
        found = at + key[0].length
        at = found - 1
        continue
      }
    }
    at++
  }
  return null
}

/** The config with the plugin in it, or null when that cannot be done safely. */
export function addVitePlugin(text: string): string | null {
  const list = pluginList(text)
  const first = /^import .*$/m.exec(text)
  if (list === null || !first || first.index > list) return null
  const space = /^\s*/.exec(text.slice(list))![0]
  const empty = text[list + space.length] === "]"
  // In the style of the file: one plugin a line or all in one.
  const call = empty
    ? "hotpaint()"
    : `${space.includes("\n") ? space : ""}hotpaint(),${space.includes("\n") ? "" : " "}`
  const at = empty || space.includes("\n") ? list : list + space.length
  const quote = first[0].includes("'") ? "'" : '"'
  const end = `${/;\s*$/.test(first[0]) ? ";" : ""}${text.includes("\r\n") ? "\r\n" : "\n"}`
  const line = `import hotpaint from ${quote}hotpaint/vite${quote}${end}`
  return text.slice(0, first.index) + line + text.slice(first.index, at) + call + text.slice(at)
}

export function removeVitePlugin(text: string): Removal {
  if (!hasVitePlugin(text)) return { text, state: "absent" }
  const rest = text.replace(IMPORT, "").replace(CALL, "")
  return hasVitePlugin(rest) ? { text, state: "conflict" } : { text: rest, state: "removed" }
}
