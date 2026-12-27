import { spawn, spawnSync } from "node:child_process"
import { readdirSync } from "node:fs"
import { join, resolve } from "node:path"

/**
 * What a commit needs: the static checks, the unit tests, and in Chromium the browser tests that
 * the changed files can affect. Names of files as arguments stand in for those git reports.
 * The other browsers and versions wait for `npm run test:all`, before a release.
 */

const root = resolve(import.meta.dirname, "..")
const ALL = readdirSync(join(root, "tests/e2e"))
  .filter((name) => name.endsWith(".spec.ts") && !/^(timing|motion)\./.test(name))
  .map((name) => name.replace(".spec.ts", ""))
/** Installing and removing, which take long and never look at a cue. */
const SETUP = ["packages", "lifecycle"]
const CUES = ALL.filter((name) => !SETUP.includes(name))

/** The first that matches decides. What none matches can affect everything. @type {[RegExp, string[]][]} */
const AFFECTS = [
  [/^src\/(runtime|overlay)\//, CUES],
  [/^src\/review\//, ["review"]],
  [/^src\/nuxt\//, ["frameworks"]],
  [/^src\/vite\//, ["vite", "frameworks"]],
  [/^tests\/e2e\/(timing|motion)\.spec\.ts$/, []],
  [/^(docs|scripts|test-results|tests\/unit|\.github)\/|\.md$/, []],
]

/** @param {string} file */
function affectedBy(file) {
  const spec = /^tests\/e2e\/([\w-]+)\.spec\.ts$/.exec(file)?.[1]
  if (spec && ALL.includes(spec)) return [spec]
  return AFFECTS.find(([pattern]) => pattern.test(file))?.[1] ?? ALL
}

function changed() {
  const { status, stdout, stderr } = spawnSync(
    "git",
    ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"],
    { cwd: root, encoding: "utf8" },
  )
  if (status !== 0) throw new Error(stderr)
  return stdout.split("\0").flatMap((line) => (line ? [line.slice(3)] : []))
}

/** @param {string} command @param {string[]} args @returns {Promise<boolean>} */
const passes = (command, args) =>
  new Promise((done) => {
    const child = spawn(command, args, { cwd: root, stdio: "inherit" })
    child.once("error", () => done(false))
    child.once("close", (code) => done(code === 0))
  })

const files = process.argv.length > 2 ? process.argv.slice(2) : changed()
const specs = [...new Set(files.flatMap(affectedBy))].sort()
const checks = await Promise.all([
  passes("npx", ["prettier", "--check", "--log-level", "warn", "."]),
  passes("npm", ["run", "--silent", "typecheck"]),
  passes("npm", ["run", "--silent", "lint"]),
  passes("npx", ["vitest", "run", "--dir", "tests/unit", "--reporter=dot"]),
])
if (checks.includes(false)) process.exit(1)
console.log(`Browser tests: ${specs.length === ALL.length ? "all" : specs.join(", ") || "none"}`)
const names = specs.map((name) => `/${name}.spec.ts`)
if (
  names.length > 0 &&
  !(await passes("npx", ["playwright", "test", ...names, "--project=chromium"]))
)
  process.exit(1)
