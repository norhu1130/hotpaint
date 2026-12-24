import { basename, extname } from "node:path"

/** Files whose words can show up on the page, translations and articles included. */
const MARKUP_EXTENSIONS = new Set([
  ".tsx",
  ".jsx",
  ".ts",
  ".js",
  ".mjs",
  ".mdx",
  ".md",
  ".json",
  ".vue",
  ".svelte",
])
/** For developers and agents, such as README.md and AGENTS.md. */
const NOTES = /^[A-Z_-]+\.md$/
/** Settings of tools, some of which an install or a type check rewrites. */
const SETTINGS =
  /^(package|package-lock|npm-shrinkwrap|components|vercel|turbo|opencode|[jt]sconfig.*)\.json$/
const STYLE_EXTENSIONS = new Set([".css", ".scss", ".sass", ".less"])
/** Build output at the top of a package. Further down these are ordinary names, as of a route. */
const OUTPUT_FOLDERS = new Set(["dist", "build", "out", "coverage"])

export const kindOf = (file: string): "markup" | "style" | null => {
  if (SETTINGS.test(basename(file)) || NOTES.test(basename(file))) return null
  const extension = extname(file).toLowerCase()
  if (STYLE_EXTENSIONS.has(extension)) return "style"
  return MARKUP_EXTENSIONS.has(extension) ? "markup" : null
}

/** Dependencies, and the folders that tools hide. */
export const isHidden = (file: string) =>
  file.split("/").some((part) => part === "node_modules" || /^\.[^.]/.test(part))

/** `file` is a path inside of one package. */
export const ignored = (file: string) => {
  const slash = file.indexOf("/")
  return isHidden(file) || OUTPUT_FOLDERS.has(slash < 0 ? file : file.slice(0, slash))
}
