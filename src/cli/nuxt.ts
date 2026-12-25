import { existsSync } from "node:fs"
import { join } from "node:path"
import type { Removal } from "./managed"
import { exportedObject, listIn, putFirst } from "./vite"

/** Finds and edits the config of Nuxt. Whatever does not look familiar is left alone. */

const FILES = ["ts", "mts", "js", "mjs"].map((extension) => `nuxt.config.${extension}`)

export const nuxtConfigs = (root: string) => FILES.filter((file) => existsSync(join(root, file)))

/** The whole list as `init` adds it to a config that had none. */
const OWN_LIST = /(\r?\n)?[ \t]*modules: \[(["'])hotpaint\/nuxt\2\],?/
const ENTRY = /(["'])hotpaint\/nuxt\1(,\s*)?/

export const isNuxtReady = (text: string) => ENTRY.test(text)

/** The config with the module in it, or null when that cannot be done safely. */
export function addNuxtModule(text: string): string | null {
  const object = exportedObject(text, "defineNuxtConfig")
  if (object === null) return null
  const list = listIn(text, object, "modules")
  if (list === "unclear") return null
  const quote = /"/.test(text) && !/'/.test(text) ? '"' : "'"
  const entry = `${quote}hotpaint/nuxt${quote}`
  if (list !== null) return putFirst(text, list, entry)
  const line = text.includes("\r\n") ? "\r\n" : "\n"
  const rest = text.slice(object)
  const own = `modules: [${entry}]`
  // An object on one line stays on one line.
  const added = /^\s*\r?\n/.test(rest) ? `${line}  ${own},` : /^\s*\}/.test(rest) ? own : ` ${own},`
  return text.slice(0, object) + added + rest
}

export function removeNuxtModule(text: string): Removal {
  if (!/hotpaint/.test(text)) return { text, state: "absent" }
  const alone = text.replace(OWN_LIST, "")
  const rest = alone === text ? text.replace(ENTRY, "") : alone
  return /hotpaint/.test(rest) ? { text, state: "conflict" } : { text: rest, state: "removed" }
}
