import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { isLive, readDiscovery, readStatus } from "../server/discovery"
import { targetsAbove } from "./above"
import { CLAUDE, TARGETS, titleOf, usedAgents, type Target } from "./agents"
import { appOf } from "./frameworks"
import { hooksDisabled } from "./init"
import { hookState } from "./managed"
import { readManifest } from "./manifest"
import { commandsOf, findManager } from "./packages"
import { bold, dim, green, red, withCode, yellow } from "./paint"
import { readPackage, readText } from "./project"

const ago = (ms: number) => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return seconds < 90 ? `${seconds} s ago` : `${Math.round(seconds / 60)} min ago`
}

/** Lines of the report, and how many of them ask for something to be fixed. */
class Report {
  broken = 0

  good(text: string) {
    console.log(`  ${green("✓")} ${text}`)
  }

  /** Not a mistake, but something is still to do. */
  open(text: string, step: string) {
    console.log(`  ${yellow("!")} ${text}`)
    this.hint(step)
  }

  bad(text: string, step?: string) {
    this.broken++
    console.log(`  ${red("✗")} ${text}`)
    if (step) this.hint(step)
  }

  hint(text: string) {
    console.log(`    ${withCode(text, dim)}`)
  }
}

/** Look at a setup without changing anything. Returns false when something has to be fixed. */
export async function doctor(root: string): Promise<boolean> {
  const report = new Report()
  const pkg = readPackage(root)
  const manager = findManager(root)
  const say = commandsOf("problem" in manager ? "npm" : manager.name)
  const init = `${say.hotpaint} init`

  console.log(bold("App"))
  const app = appOf(root, pkg, say.install)
  if ("problem" in app) report.bad(app.problem)
  else report.good(`${app.framework.title} ${app.version}`)
  if ("problem" in manager) report.bad(manager.problem, "Until then, `init` and `remove` stop.")
  else report.good(`Package manager: ${manager.name}`)

  const version = installedVersion(root)
  if (version) report.good(`hotpaint ${version} is installed`)
  else report.bad("hotpaint is not installed", `Run \`${init}\`, or \`${say.install}\`.`)
  for (const { ok, text } of app.framework.inspect(root, pkg))
    if (ok) report.good(text)
    else report.bad(text, `Run \`${init}\`.`)

  const discovery = readDiscovery(root)
  const running = discovery !== null && (await isLive(discovery))
  const status = running ? await readStatus(discovery) : null

  console.log(`\n${bold("Agents")}`)
  const left = checkAgents(root, report, init, status)
  if (left.length > 0)
    report.open(
      `Found on this computer and not set up: ${left.join(", ")}`,
      `If you use one of them here: \`${init} --agents <name>\`.`,
    )

  const above = targetsAbove(root)
  if (above.length > 0 && !above.some(({ target }) => stateOf(root, target) === "ready"))
    report.open(
      "Agents that you start at the top of the repository are not connected",
      `Run \`${init}\` to connect them.`,
    )

  console.log(`\n${bold("Dev server")}`)
  if (!running)
    report.open(
      "Not running",
      `Start it with \`${say.dev}\` and run this again to test the connection.`,
    )
  else if (!status) report.bad("Runs an earlier version of Hotpaint", "Restart it.")
  else if (status.tabs === 0)
    report.open("Running, but no page is connected", "Open or reload your app in a browser.")
  else report.good(`Running, ${status.tabs} ${status.tabs === 1 ? "page" : "pages"} connected`)

  const { broken } = report
  console.log(
    broken === 0
      ? `\n${green("Nothing to fix.")}`
      : `\n${red(`${broken} ${broken === 1 ? "thing" : "things"} to fix.`)}`,
  )
  return broken === 0
}

const stateOf = (root: string, target: Target) =>
  hookState(target, readText(join(root, target.file)))

type Status = NonNullable<Awaited<ReturnType<typeof readStatus>>>

/** Returns the names of the agents that are used here and not connected. */
function checkAgents(root: string, report: Report, init: string, status: Status | null): string[] {
  const ours = Object.keys(readManifest(root)?.agents ?? {})
  const used = usedAgents(root)
  const left: string[] = []
  for (const target of TARGETS) {
    const title = titleOf(target)
    const add = `Run \`${init} --agents ${target.id}\`.`
    const state = stateOf(root, target)
    if (state === "ready") checkConnected(root, report, target, status)
    else if (state === "outdated")
      report.bad(`${title}: hooks are incomplete or of an earlier version`, add)
    else if (ours.includes(target.id) && state === "conflict")
      report.bad(
        `${title}: ${target.file} was edited or cannot be read`,
        "Check that file by hand.",
      )
    else if (ours.includes(target.id))
      report.bad(`${title}: hooks are gone from ${target.file}`, add)
    else if (used.includes(target)) left.push(title)
  }
  return left
}

function checkConnected(root: string, report: Report, target: Target, status: Status | null) {
  const title = titleOf(target)
  const heard = status?.agents[target.id]
  if (target.id === CLAUDE.id && hooksDisabled(root))
    return report.bad(`${title}: hooks are turned off (disableAllHooks)`, "Remove that setting.")
  if (heard !== undefined) return report.good(`${title}: last heard ${ago(Date.now() - heard)}`)
  if (status)
    report.open(
      `${title}: hooks are in place, but nothing was heard since the dev server started`,
      "That is normal until it works on something in this folder.",
    )
  else report.good(`${title}: hooks are in place`)
  if (target.note) report.hint(target.note)
}

/** Found the way the hooks and the bundler find it, so also in the root of a workspace. */
function installedVersion(root: string): string | null {
  try {
    const file = createRequire(join(root, "package.json")).resolve("hotpaint/package.json")
    if (!existsSync(join(dirname(file), "dist/hook.cjs"))) return null
    return (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version
  } catch {
    return null
  }
}
