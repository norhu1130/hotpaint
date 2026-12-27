import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { messageOf } from "../shared/errors"
import { targetsAbove } from "./above"
import { CLAUDE, pickAgents, TARGETS, titleOf, usedAgents, type Target } from "./agents"
import { askAgents, askToApply, canAsk } from "./ask"
import { appOf, stepsOf, type Edit, type Framework } from "./frameworks"
import { hookFile, hookState, missingHookKeys, parseSettings, setDevScript } from "./managed"
import { deleteManifest, readManifest, writeManifest, type Manifest } from "./manifest"
import { commandsOf, findManager, install, uninstall, type Manager } from "./packages"
import { bold, dim, green, red, withCode } from "./paint"
import { repositoryOf } from "../server/repository"
import {
  parentsOf,
  readPackage,
  readText,
  removeIfEmpty,
  UserError,
  writeText,
  type PackageJson,
} from "./project"

type InitOptions = {
  dryRun: boolean
  from: string
  /** Names separated by commas, or `all`. Without it, the agents that are in use. */
  agents?: string
  /** Print the contents of new hook files too. */
  verbose: boolean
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
  /** Returns the reason when the hooks cannot be added. */
  const connect = (target: Target, record: "agents" | "above"): string | null => {
    const { id, file } = target
    const text = readText(join(root, file))
    const after = hookFile(target, text)
    if (after === null) return `${file} has contents that Hotpaint cannot merge with safely.`
    // Also when no event was added: an entry of an earlier version is replaced in place.
    if (after === (text ?? "")) return null
    edits.push({ file, before: text, after })
    manifest[record] = {
      [id]: {
        created: text === null,
        folders: missingFolders(root, file),
        createdKeys: target.kind === "entries" ? missingHookKeys(text ?? "", target) : [],
      },
      ...manifest[record],
    }
    return null
  }
  const above = targetsAbove(root)
  for (const target of targets) {
    const reason = connect(target, "agents")
    if (reason) {
      if (target.id === "claude") throw manual(reason, framework, say)
      skipped.push(`${reason} Edits by ${titleOf(target)} will only get a plain outline.`)
      continue
    }
    ready.push(target)
    const top = above.find(({ id }) => id === target.id)?.target
    const problem = top && connect(top, "above")
    if (problem)
      skipped.push(
        `${problem} Edits by ${titleOf(target)} will only get a plain outline when it is started at the top of the repository.`,
      )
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
  console.log(`\n${bold(`${before === null ? "create" : "update"} ${file}`)}`)
  const old = (before ?? "").split(/\r?\n/)
  let at = 0
  for (const line of after.split(/\r?\n/)) {
    const same = old.indexOf(line, at)
    if (same < 0 || line === "") {
      if (line) console.log(green(`  + ${line}`))
      continue
    }
    for (const gone of old.slice(at, same)) if (gone) console.log(red(`  - ${gone}`))
    at = same + 1
  }
  for (const gone of old.slice(at)) if (gone) console.log(red(`  - ${gone}`))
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
  if (connected.length > 0) console.log(`Already set up: ${connected.map(titleOf).join(", ")}`)
  // On a second run, the ones that were left out before are not suggested again.
  const suggested = connected.length > 0 ? [] : used
  const chosen = offered.length > 0 ? await askAgents(offered, suggested) : []
  return chosen && [...connected, ...chosen]
}

type Plan = ReturnType<typeof plan>

/** Tell what is going to change. New hook files are only named, unless asked for in full. */
function printPlan({ edits, script, ready }: Plan, first: string | null, verbose: boolean) {
  if (first) console.log(first)
  if (script) {
    console.log(`\n${bold("update package.json")}`)
    console.log(red(`  - "dev": "${script.previous}"`))
    console.log(green(`  + "dev": "${script.managed}"`))
  }
  // New hook files are long and all alike. What changes in own files matters.
  const isNewHooks = ({ file, before }: Edit) =>
    before === null && ready.some((target) => file.endsWith(target.file))
  const brief = verbose ? [] : edits.filter(isNewHooks)
  for (const edit of edits) if (!brief.includes(edit)) printDiff(edit)
  if (brief.length === 0) return
  console.log(
    `\n${bold("create the hooks of your agents")} ${dim("(--dry-run --verbose shows their contents)")}`,
  )
  for (const { file } of brief) console.log(green(`  + ${file}`))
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
  const madeFolders = edits
    .flatMap(({ file }) => missingFolders(root, file))
    .toSorted((a, b) => b.length - a.length)
  return () => {
    const failed: string[] = []
    const attempt = attemptOr(failed)
    for (const [file, bytes] of originals)
      attempt(relative(root, file), () => {
        if (bytes === null) rmSync(file, { force: true })
        else if (!existsSync(file) || !readFileSync(file).equals(bytes)) writeText(file, bytes)
      })
    // Somebody else can have put something there by now. That stays.
    for (const folder of madeFolders) removeIfEmpty(join(root, folder))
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
function apply(root: string, look: () => Plan, manager: Manager, source: string | null) {
  const back = [snapshot(root, [join(root, "package.json"), ...(source ? manager.files : [])], [])]
  let installed = false
  let dependency: Manifest["dependency"]
  try {
    if (source) {
      console.log(`\nInstalling with ${manager.name} ...`)
      const result = install(root, manager, source)
      if (!result.ok) throw new UserError(`The install failed.\n${result.output}`)
      installed = true
      dependency = { spec: dependencyOf(readPackage(root)) ?? "" }
    }
    // An install takes a while, and an agent can have written its settings in the meantime.
    const { edits, manifest, script } = look()
    if (dependency) manifest.dependency = dependency
    const files = edits.map(({ file }) => join(root, file))
    back.unshift(snapshot(root, files, edits))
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
    failed.push(...back.flatMap((restore) => restore()))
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
  const lockfile = manager.files.find((file) => existsSync(file))
  const written = ["package.json", ...(lockfile ? [relative(root, lockfile)] : [])]
  const toInstall =
    `install ${options.from} as a dev dependency with ${manager.name}\n` +
    `  changes ${written.join(" and ")}`
  printPlan(planned, missing ? toInstall : null, options.verbose)
  if (!readManifest(root))
    console.log(
      `\n${bold("create .hotpaint")}, which Git ignores, to remember what \`remove\` takes back`,
    )
  if (options.dryRun) {
    console.log("\nDry run. Nothing was changed.")
    return true
  }
  if (asking) {
    console.log()
    if (!(await askToApply())) return cancelled()
  }
  apply(root, () => plan(root, targets, manager), manager, missing ? options.from : null)

  console.log(`\nHooks added for: ${ready.map(titleOf).join(", ")}`)
  for (const line of [...skipped, ...ready.flatMap(({ note }) => note ?? [])])
    console.log(`- ${line}`)
  const start = planned.pkg.scripts?.dev ? `with \`${say.dev}\`` : "as usual"
  const top = repositoryOf(root)
  const folder = top ? relative(top, root) : ""
  const next = `Start your app ${start}${folder ? ` in ${folder}` : ""}.`
  console.log(`\n${green("Done.")} ${withCode(next)}`)
  console.log(
    withCode(`If an edit does not show up, run \`${say.hotpaint} doctor\` to find out why.`),
  )
  if (planned.disabled)
    console.log(
      "Claude Code hooks are turned off in this project (disableAllHooks), so its edits will only get a plain outline.",
    )
  return true
}
