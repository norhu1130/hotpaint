/** Runs `hotpaint review` with the inputs of the action. See action.yml. */
import { spawnSync } from "node:child_process"
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"

/** @param {string} name */
const input = (name) => process.env[`INPUT_${name}`]?.trim() ?? ""
/** @param {string} name @param {string | number} value */
const output = (name, value) =>
  appendFileSync(String(process.env.GITHUB_OUTPUT), `${name}=${value}\n`)

const { version } = JSON.parse(readFileSync(join(import.meta.dirname, "../package.json"), "utf8"))

/** What to install: a file, a version, or the version that this action belongs to. */
function packageSpec() {
  const given = input("VERSION")
  if (!given) return `hotpaint@${version}`
  if (existsSync(given)) return resolve(given)
  return given.startsWith("hotpaint@") ? given : `hotpaint@${given}`
}

// Tells apart what one pull request can have several of: apps, sizes, jobs and those of a matrix.
const { GITHUB_JOB = "", JOB_INDEX = "" } = process.env
const parts = [GITHUB_JOB, JOB_INDEX, input("FOLDER").replace(/^[./]+|\/+$/g, ""), input("SIZE")]
output(
  "key",
  parts
    .filter(Boolean)
    .join("-")
    .replace(/[^\w.-]+/g, "-") || "app",
)

const args = []
for (const name of ["PAGES", "BEFORE", "AFTER", "SIZE", "INSTALL", "START", "BROWSER"])
  // As one word, so that a value that begins with a dash is not taken for an option.
  if (input(name)) args.push(`--${name.toLowerCase()}=${input(name)}`)
const target = process.env.GITHUB_BASE_REF
const base = input("BASE") || (target ? `origin/${target}` : "")
if (base && !input("BEFORE")) args.push("--", base)

const folder = resolve(process.env.GITHUB_WORKSPACE ?? ".", input("FOLDER") || ".")
const report = join(folder, "hotpaint-review")
// One of an earlier step would be taken for the result of this one.
rmSync(join(report, "review.json"), { force: true })
const { status, error } = spawnSync(
  "npm",
  ["exec", "--yes", "--package", packageSpec(), "--", "hotpaint", "review", ...args],
  { cwd: folder, stdio: "inherit" },
)
if (error) console.error(error.message)
if (existsSync(join(report, "review.json"))) output("report", report)
output("status", status ?? 1)
