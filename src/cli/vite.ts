import { existsSync } from "node:fs"
import { join } from "node:path"
import type { Removal } from "./managed"

/** Finds and edits the config of Vite. Whatever does not look familiar is left alone. */

const FILES = ["ts", "mts", "js", "mjs"].map((extension) => `vite.config.${extension}`)

export const viteConfigs = (root: string) => FILES.filter((file) => existsSync(join(root, file)))

const IMPORT = /^import hotpaint from (["'])hotpaint\/vite\1;?\r?\n/m
/** The options that a person can add. With anything else in it, the call is not touched. */
const OPTIONS = String.raw`\{\s*watch:\s*\[[^\]{}]*\],?\s*\}`
const CALL = new RegExp(String.raw`\bhotpaint\((?:${OPTIONS})?\),?\s*`)

/** The other way in, for a config whose list of plugins is not in plain sight. */
const WRAPPED = /\bhotpaint\.wrap\(/
/** A name or a call with a name, short enough to be wrapped where it stands. */
const SHORT = /^export default ([\w$]+(?:\([\w$]*\))?)(?=;?[ \t]*\r?$)/m
const NAME = "viteConfig"
const MORE = `(?:,\\s*${OPTIONS})?`

const hasVitePlugin = (text: string) => /hotpaint/.test(text)
/** Both parts are there, as `init` or a person wrote them. */
export const isViteReady = (text: string) =>
  IMPORT.test(text) && (CALL.test(text) || WRAPPED.test(text))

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

/**
 * Leaves the config as it is and exports it with the plugin around it. As the new export is the
 * end of the file, nobody has to know where the old one ends.
 */
function wrapConfig(text: string): string | null {
  const [first, second] = text.matchAll(/^export default (?!(?:async )?(?:function|class)\b)/gm)
  // With another way to export, the one that was found can be part of a text.
  if (!first || second || /\bas default\b|^module\.exports\b/m.test(text)) return null
  if (SHORT.test(text)) return text.replace(SHORT, "export default hotpaint.wrap($1)")
  if (new RegExp(`\\b${NAME}\\b`).test(text)) return null
  const rest = text.slice(first.index + first[0].length)
  const named = `${text.slice(0, first.index)}const ${NAME} = ${rest}`
  const line = text.includes("\r\n") ? "\r\n" : "\n"
  const own = `export default hotpaint.wrap(${NAME})${/;\s*$/.test(text) ? ";" : ""}`
  return text.endsWith("\n") ? named + line + own + line : named + line + line + own
}

function unwrapConfig(text: string): string {
  const short = new RegExp(String.raw`\bhotpaint\.wrap\(([\w$]+(?:\([\w$]*\))?)${MORE}\)`)
  const own = new RegExp(
    `\\r?\\n(\\r?\\n)?export default hotpaint\\.wrap\\(${NAME}${MORE}\\);?(\\r?\\n)?`,
  )
  const found = own.exec(text)
  if (!found) return text.replace(short, "$1")
  // The end of the last line stays, if the file had one.
  const rest = text.replace(own, found[1] && found[2] ? found[1] : "")
  const uses = rest.match(new RegExp(`\\b${NAME}\\b`, "g"))?.length
  const line = new RegExp(`^const ${NAME} = `, "m")
  if (uses === 1 && line.test(rest)) return rest.replace(line, "export default ")
  // Not as `init` writes it, or used in other places by now: the name stays and is exported.
  return text.replace(short, "$1")
}

/** The config with the plugin in it, or null when that cannot be done safely. */
export function addVitePlugin(text: string): string | null {
  const object = exportedObject(text, "defineConfig")
  const list = object === null ? null : listIn(text, object, "plugins")
  const first = /^import .*$/m.exec(text)
  if (!first) return null
  const quote = first[0].includes("'") ? "'" : '"'
  const end = `${/;\s*$/.test(first[0]) ? ";" : ""}${text.includes("\r\n") ? "\r\n" : "\n"}`
  const line = `import hotpaint from ${quote}hotpaint/vite${quote}${end}`
  const isPlain = typeof list === "number" && first.index < list
  const config = isPlain ? putFirst(text, list, "hotpaint()") : wrapConfig(text)
  // An import can stand below the export, whose text is longer now.
  const at = config?.search(/^import .*$/m) ?? 0
  return config && config.slice(0, at) + line + config.slice(at)
}

export function removeVitePlugin(text: string): Removal {
  if (!hasVitePlugin(text)) return { text, state: "absent" }
  const rest = unwrapConfig(text.replace(IMPORT, "")).replace(CALL, "")
  return hasVitePlugin(rest) ? { text, state: "conflict" } : { text: rest, state: "removed" }
}
