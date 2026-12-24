import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { messageOf } from "../shared/errors"
import { CLAUDE, pickAgents, TARGETS, titleOf, usedAgents, type Target } from "./agents"
import { askAgents, askToApply, canAsk } from "./ask"
import { appOf, stepsOf, type Edit, type Framework } from "./frameworks"
import { hookFile, hookState, missingHookKeys, parseSettings, setDevScript } from "./managed"
import { deleteManifest, readManifest, writeManifest, type Manifest } from "./manifest"
import { commandsOf, findManager, install, uninstall, type Manager } from "./packages"
import { parentsOf, readPackage, readText, UserError, writeText, type PackageJson } from "./project"

type InitOptions = {
  dryRun: boolean
  from: string
  /** Names separated by commas, or `all`. Without it, the agents that are in use. */
  agents?: string
  /** Do not ask, even at a terminal. */
  yes: boolean
}

const dependencyOf = (pkg: PackageJson) =>
  pkg.devDependencies?.hotpaint ?? pkg.dependencies?.hotpaint

function manual(reason: string, framework: Framework, say = commandsOf("npm")): UserError {
  return new UserError(
    `${reason} Nothing was changed. To set up by hand:\n\n${stepsOf(framework, say.add)}`,
  )
}

function managerOf(root: string): Manager {
  const manager = findManager(root)
  if ("problem" in manager)
    throw manual(manager.problem, appOf(root, readPackage(root), "npm install").framework)
  return manager
}

/** Work out every edit first. Any doubt stops here, before a single write. */
function plan(root: string, targets: Target[], manager: Manager) {
  const pkg = readPackage(root)
  const say = commandsOf(manager.name)
  const app = appOf(root, pkg, say.install)
  const { framework } = app
  if ("problem" in app)
    throw app.absent ? new UserError(app.problem) : manual(app.problem, framework, say)
  const wiring = framework.wire(root, pkg)
  if ("problem" in wiring) throw manual(wiring.problem, framework, say)

  const { script } = wiring
  const edits = [...wiring.edits]
  const manifest: Manifest = { ...readManifest(root), v: 1 }
  if (script) manifest.script = script
  if (wiring.client) manifest.client = wiring.client

  const ready: Target[] = []
  const skipped: string[] = []
  for (const target of targets) {
    const { id, file } = target
    const text = readText(join(root, file))
    const after = hookFile(target, text)
    if (after === null) {
      const reason = `${file} has contents that Hotpaint cannot merge with safely.`
      if (id === "claude") throw manual(reason, framework, say)
      skipped.push(`${reason} ${titleOf(target)} edits stay unnamed.`)
      continue
    }
    ready.push(target)
    // Also when no event was added: an entry of an earlier version is replaced in place.
    if (after === (text ?? "")) continue
    edits.push({ file, before: text, after })
    manifest.agents = {
      [id]: {
        created: text === null,
        folders: missingFolders(root, file),
        createdKeys: target.kind === "entries" ? missingHookKeys(text ?? "", target) : [],
      },
      ...manifest.agents,
    }
  }
  return { pkg, edits, manifest, script, ready, skipped, disabled: hooksDisabled(root) }
}

/** Folders on the way to a file that do not exist yet, the deepest first. */
const missingFolders = (root: string, file: string) =>
  parentsOf(file).filter((folder) => !existsSync(join(root, folder)))

export function hooksDisabled(root: string): boolean {
  return [CLAUDE.file, ".claude/settings.json"].some(
    (file) => parseSettings(readText(join(root, file)) ?? "{}")?.disableAllHooks === true,
  )
}

/** Lines that go and lines that come. An edit adds a few and never moves one. */
function printDiff({ file, before, after }: Edit) {
  console.log(`\n${before === null ? "create" : "update"} ${file}`)
  const old = (before ?? "").split(/\r?\n/)
  let at = 0
  for (const line of after.split(/\r?\n/)) {
    const same = old.indexOf(line, at)
    if (same < 0 || line === "") {
      if (line) console.log(`  + ${line}`)
      continue
    }
    for (const gone of old.slice(at, same)) if (gone) console.log(`  - ${gone}`)
    at = same + 1
  }
  for (const gone of old.slice(at)) if (gone) console.log(`  - ${gone}`)
}

/** The agents named with `--agents`, or null when nobody named any. */
function namedAgents(list: string | undefined): Target[] | null {
  if (list === undefined) return null
  const picked = pickAgents(list)
  if ("targets" in picked) return picked.targets
  throw new UserError(
    `Unknown agent: ${picked.unknown || "(none)"}. Use all, or any of ` +
      `${TARGETS.map(({ id }) => id).join(", ")}. Start other agents with \`hotpaint run --\`.`,
  )
}

/** Ask which agents to connect. Those that are connected stay. Null when the user stops. */
async function askForAgents(root: string, used: Target[]): Promise<Target[] | null> {
  const isSetUp = (target: Target) =>
    ["ready", "outdated"].includes(hookState(target, readText(join(root, target.file))))
  const connected = TARGETS.filter(isSetUp)
  const offered = TARGETS.filter((target) => !connected.includes(target))
  if (connected.length > 0) console.log(`Already connected: ${connected.map(titleOf).join(", ")}`)
  // On a second run, the ones that were left out before are not suggested again.
  const suggested = connected.length > 0 ? [] : used
  const chosen = offered.length > 0 ? await askAgents(offered, suggested) : []
  return chosen && [...connected, ...chosen]
}

type Plan = ReturnType<typeof plan>

/** Tell what is going to change. At a question, new hook files are only named. */
function printPlan({ edits, script, ready }: Plan, first: string | null, asking: boolean) {
  if (first) console.log(first)
  if (script) {
    console.log("\nupdate package.json")
    console.log(`  - "dev": "${script.previous}"`)
    console.log(`  + "dev": "${script.managed}"`)
  }
  // New hook files are long and all alike. At a question, what changes in own files matters.
  const isNewHooks = ({ file, before }: Edit) =>
    before === null && ready.some((target) => target.file === file)
  const brief = asking ? edits.filter(isNewHooks) : []
  for (const edit of edits) if (!brief.includes(edit)) printDiff(edit)
  if (brief.length === 0) return
  console.log("\ncreate the hooks of your agents (--dry-run shows their contents)")
  for (const { file } of brief) console.log(`  + ${file}`)
}

/**
 * Remember the files and folders as they are. The function that is returned puts them back
 * and names what it could not.
 */
function snapshot(root: string, files: string[], edits: Edit[]): () => string[] {
  // As bytes, because one of the lockfiles is not text.
  const originals = new Map(
    files.map((file) => [file, existsSync(file) ? readFileSync(file) : null]),
  )
  const hadManifest = readManifest(root)
  const madeFolders = edits.flatMap(({ file }) => missingFolders(root, file))
  return () => {
    const failed: string[] = []
    const attempt = attemptOr(failed)
    for (const [file, bytes] of originals)
      attempt(relative(root, file), () => {
        if (bytes === null) rmSync(file, { force: true })
        else if (!existsSync(file) || !readFileSync(file).equals(bytes)) writeText(file, bytes)
      })
    for (const folder of madeFolders)
      attempt(folder, () => rmSync(join(root, folder), { recursive: true, force: true }))
    attempt(".hotpaint", () =>
      hadManifest ? writeManifest(root, hadManifest) : deleteManifest(root),
    )
    return failed
  }
}

/** Runs steps of which each has to be tried, and collects the names of those that fail. */
const attemptOr = (failed: string[]) => (label: string, action: () => void) => {
  try {
    action()
  } catch {
    failed.push(label)
  }
}

/** Install and write everything, or nothing. */
function apply(root: string, planned: Plan, manager: Manager, source: string | null) {
  const { edits, manifest, script } = planned
  const own = ["package.json", ...edits.map((edit) => edit.file)].map((file) => join(root, file))
  const restore = snapshot(root, [...own, ...(source ? manager.files : [])], edits)
  let installed = false
  try {
    if (source) {
      console.log(`\nInstalling with ${manager.name} ...`)
      const result = install(root, manager, source)
      if (!result.ok) throw new UserError(`The install failed.\n${result.output}`)
      installed = true
      manifest.dependency = { spec: dependencyOf(readPackage(root)) ?? "" }
    }
    // Record ownership first, so an interrupted run can still be removed.
    writeManifest(root, manifest)
    if (script) {
      const file = join(root, "package.json")
      writeText(file, setDevScript(readText(file)!, script.managed))
    }
    for (const { file, after } of edits) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeText(join(root, file), after)
    }
  } catch (error) {
    const failed: string[] = []
    if (installed) attemptOr(failed)("node_modules/hotpaint", () => void uninstall(root, manager))
    failed.push(...restore())
    const reason = messageOf(error)
    throw new UserError(
      failed.length === 0
        ? `${reason}\nAll changes were rolled back.`
        : `${reason}\nRollback was incomplete. Check these by hand: ${failed.join(", ")}`,
    )
  }
}

/** Returns false when the user decided against it. */
export async function init(root: string, options: InitOptions): Promise<boolean> {
  const named = namedAgents(options.agents)
  readPackage(root)
  const manager = managerOf(root)
  const say = commandsOf(manager.name)
  const asking = !options.yes && !options.dryRun && canAsk()
  const cancelled = () => {
    console.log("Nothing was changed.")
    return false
  }

  let targets = named ?? usedAgents(root)
  if (asking && !named) {
    // An app that is not supported is refused before any question.
    plan(root, targets, manager)
    const chosen = await askForAgents(root, targets)
    if (!chosen) return cancelled()
    targets = chosen
  }
  const planned = plan(root, targets, manager)
  const { ready, skipped } = planned
  const missing = dependencyOf(planned.pkg) === undefined
  if (!missing && !planned.script && planned.edits.length === 0) {
    console.log("Hotpaint is already set up. Nothing to change.")
    for (const line of skipped) console.log(line)
    return true
  }
  const toInstall = `install ${options.from} as a dev dependency with ${manager.name}`
  printPlan(planned, missing ? toInstall : null, asking)
  if (options.dryRun) {
    console.log("\nDry run. Nothing was changed.")
    return true
  }
  if (asking) {
    console.log()
    if (!(await askToApply())) return cancelled()
  }
  apply(root, planned, manager, missing ? options.from : null)

  console.log(`\nConnected agents: ${ready.map(titleOf).join(", ")}`)
  for (const line of [...skipped, ...ready.flatMap(({ note }) => note ?? [])])
    console.log(`- ${line}`)
  console.log(`\nDone. Start your app with \`${say.dev}\`.`)
  console.log(`If a cue does not show up, \`${say.hotpaint} doctor\` tells why.`)
  if (planned.disabled)
    console.log(
      "Claude Code hooks are turned off in this project (disableAllHooks), so edits stay unnamed.",
    )
  return true
}
