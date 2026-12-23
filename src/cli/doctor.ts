import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { isLive, readDiscovery, readStatus } from "../server/discovery"
import { CLAUDE, TARGETS, titleOf, usedAgents } from "./agents"
import { clientFiles, hooksDisabled, supportOf } from "./init"
import { hasClientBlock, hookState } from "./managed"
import { readManifest } from "./manifest"
import { commandsOf, findManager } from "./packages"
import { readPackage, readText } from "./project"

const ago = (ms: number) => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return seconds < 90 ? `${seconds} s ago` : `${Math.round(seconds / 60)} min ago`
}

/** Look at a setup without changing anything. Returns false when something has to be fixed. */
export async function doctor(root: string): Promise<boolean> {
  let broken = 0
  const good = (text: string) => console.log(`  ✓ ${text}`)
  const hint = (text: string) => console.log(`    ${text}`)
  const open = (text: string, step: string) => {
    console.log(`  ! ${text}`)
    hint(step)
  }
  const bad = (text: string, step?: string) => {
    broken++
    console.log(`  ✗ ${text}`)
    if (step) hint(step)
  }

  const pkg = readPackage(root)
  const manager = findManager(root)
  const say = commandsOf("problem" in manager ? "npm" : manager.name)
  const init = `${say.hotpaint} init`

  console.log("App")
  const support = supportOf(root, say.install)
  if ("problem" in support) bad(support.problem)
  else good(`Next.js ${support.version}`)
  if ("problem" in manager) bad(manager.problem, "Until then, `init` and `remove` stop.")
  else good(`Package manager: ${manager.name}`)

  const version = installedVersion(root)
  if (version) good(`hotpaint ${version} is installed`)
  else bad("hotpaint is not installed", `Run \`${init}\`, or \`${say.install}\`.`)
  if (
    Object.values(pkg.scripts ?? {}).some((script) => /\bhotpaint dev -- next dev\b/.test(script))
  )
    good("A script starts Next.js through Hotpaint")
  else bad("No script starts Next.js through Hotpaint", `Run \`${init}\`.`)
  const client = clientFiles(root).find((file) => hasClientBlock(readText(join(root, file)) ?? ""))
  if (client) good(`${client} loads Hotpaint`)
  else bad("The page does not load Hotpaint", `Run \`${init}\`.`)

  const discovery = readDiscovery(root)
  const running = discovery !== null && (await isLive(discovery))
  const status = running ? await readStatus(discovery) : null

  console.log("\nAgents")
  const ours = Object.keys(readManifest(root)?.agents ?? {})
  const used = usedAgents(root)
  const left: string[] = []
  for (const target of TARGETS) {
    const title = titleOf(target)
    const state = hookState(target, readText(join(root, target.file)))
    const heard = status?.agents[target.id]
    const add = `Run \`${init} --agents ${target.id}\`.`
    if (state === "ready") {
      if (target.id === CLAUDE.id && hooksDisabled(root))
        bad(`${title}: hooks are turned off (disableAllHooks)`, "Remove that setting.")
      else if (heard !== undefined) good(`${title}: last heard ${ago(Date.now() - heard)}`)
      else if (status) {
        open(
          `${title}: hooks are in place, but nothing was heard since the dev server started`,
          "That is normal until it works on something in this folder.",
        )
        if (target.note) hint(target.note)
      } else {
        good(`${title}: hooks are in place`)
        if (target.note) hint(target.note)
      }
    } else if (state === "outdated")
      bad(`${title}: hooks are incomplete or of an earlier version`, add)
    else if (ours.includes(target.id))
      bad(
        state === "conflict"
          ? `${title}: ${target.file} was edited or cannot be read`
          : `${title}: hooks are gone from ${target.file}`,
        state === "conflict" ? "Check that file by hand." : add,
      )
    else if (used.includes(target)) left.push(title)
  }
  if (left.length > 0)
    open(
      `Not set up: ${left.join(", ")}`,
      `If you use one of them here: \`${init} --agents <name>\`.`,
    )

  console.log("\nDev server")
  if (!running)
    open("Not running", `Start it with \`${say.dev}\` and run this again to test the connection.`)
  else if (!status) bad("Runs an earlier version of Hotpaint", "Restart it.")
  else if (status.tabs === 0)
    open("Running, but no page is connected", "Open or reload your app in a browser.")
  else good(`Running, ${status.tabs} ${status.tabs === 1 ? "page" : "pages"} connected`)

  console.log(
    broken === 0 ? "\nNothing to fix." : `\n${broken} ${broken === 1 ? "thing" : "things"} to fix.`,
  )
  return broken === 0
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
