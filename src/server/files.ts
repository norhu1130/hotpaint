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
  ".yaml",
  ".yml",
  ".vue",
  ".svelte",
])
/** Pages that a backend fills in: ERB, Django, Jinja, Twig, Blade, Phoenix and the like. */
const TEMPLATE =
  /\.(html?|erb|haml|slim|heex|eex|jinja2?|j2|twig|liquid|ejs|hbs|handlebars|cshtml|blade\.php)$/i
/** For developers and agents, such as README.md and AGENTS.md. */
const NOTES = /^[A-Z_-]+\.md$/
/** Settings of tools, some of which an install or a type check rewrites. */
const SETTINGS =
  /^((package|package-lock|npm-shrinkwrap|components|vercel|turbo|opencode|[jt]sconfig.*)\.json|(pnpm-lock|pnpm-workspace|(docker-)?compose.*)\.ya?ml)$/
const STYLE_EXTENSIONS = new Set([".css", ".scss", ".sass", ".less"])
/** Build output and copied dependencies at the top of a package. Further down these are ordinary names, as of a route. */
const OUTPUT_FOLDERS = new Set([
  "dist",
  "build",
  "out",
  "coverage",
  "vendor",
  "hotpaint-review",
  "playwright-report",
  "test-results",
])

export const kindOf = (file: string): "markup" | "style" | null => {
  if (SETTINGS.test(basename(file)) || NOTES.test(basename(file))) return null
  if (TEMPLATE.test(file)) return "markup"
  const extension = extname(file).toLowerCase()
  if (STYLE_EXTENSIONS.has(extension)) return "style"
  return MARKUP_EXTENSIONS.has(extension) ? "markup" : null
}

/** Dependencies, and the folders that tools hide. */
export const isHidden = (file: string) =>
  file
    .split("/")
    .some((part) => part === "node_modules" || part === "site-packages" || /^\.[^.]/.test(part))

/** `file` is a path inside of one package. */
export const ignored = (file: string) => {
  const slash = file.indexOf("/")
  return isHidden(file) || OUTPUT_FOLDERS.has(slash < 0 ? file : file.slice(0, slash))
}
