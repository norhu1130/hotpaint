import { existsSync, readdirSync, rmSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { repositoryOf } from "../server/repository"
import { isLive, readDiscovery } from "../server/discovery"
import { targetsAbove, type Above } from "./above"
import { appsIn, sameButApps, TARGETS, targetsFor, type Target } from "./agents"
import { cleanClient, findClient } from "./frameworks"
import {
  hookFile,
  hookState,
  isEmptyObject,
  missingHookKeys,
  removeHooks,
  setDevScript,
} from "./managed"
import { deleteManifest, readManifest, writeManifest, type Manifest } from "./manifest"
import { commandsOf, findManager, uninstall } from "./packages"
import { green, withCode } from "./paint"
import {
  findNextDev,
  parentsOf,
  readPackage,
  readText,
  removeIfEmpty,
  UserError,
  writeText,
} from "./project"

/**
 * What can be told without the record of `init`, which is not shared: in another clone of the
 * project the script and the client file are there, and the record is not. Only what reads
 * exactly as Hotpaint writes it counts. The package is left to the user.
 */
function findSetup(root: string): Manifest | null {
  const manifest: Manifest = { v: 1 }
  const dev = readPackage(root).scripts?.dev
  const next = findNextDev(dev ?? "")
  if (next?.isManaged) manifest.script = { previous: next.plain, managed: dev! }
  const file = findClient(root)
  if (file) manifest.client = { file, created: true }
  const recordOf = (target: Target): [string, Agent][] => {
    const state = hookState(target, readText(join(root, target.file)))
    if (state !== "ready" && state !== "outdated") return []
    const createdKeys = target.kind === "entries" ? missingHookKeys("", target) : []
    return [[target.id, { created: true, folders: parentsOf(target.file), createdKeys }]]
  }
  // At the top of a repository, the hooks can be there for the apps below only.
  const isForBelow = (target: Target) => appsIn(readText(join(root, target.file)) ?? "").length > 0
  const agents = TARGETS.filter((target) => !isForBelow(target)).flatMap(recordOf)
  // Hooks at the top that are only for other apps do not look into this one.
  const above = targetsAbove(root).flatMap(({ target, without }) => {
    const text = readText(join(root, target.file))
    const isForThis = !without || hookState(without, text) !== "ready"
    return isForThis && hookState(target, text) === "ready" ? recordOf(target) : []
  })
  if (agents.length > 0) manifest.agents = Object.fromEntries(agents)
  if (above.length > 0) manifest.above = Object.fromEntries(above)
  return manifest.script || manifest.client || manifest.agents || manifest.above ? manifest : null
}

type Script = NonNullable<Manifest["script"]>
type Client = NonNullable<Manifest["client"]>
type Agent = NonNullable<Manifest["agents"]>[string]
type Dependency = NonNullable<Manifest["dependency"]>

/** What the user has to look at, and the record that a second run needs for it. */
type Rest = { left: Manifest; conflicts: string[] }

/** Undo only what `init` did. Returns false when something needs the user's attention. */
export async function remove(root: string): Promise<boolean> {
  const recorded = readManifest(root)
  const manifest = recorded ?? findSetup(root)
  if (!manifest) {
    console.log("No Hotpaint setup found here. Nothing to remove.")
    return true
  }
  const running = readDiscovery(root)
  if (running && (await isLive(running)))
    throw new UserError("The dev server is running. Stop it first, then run this again.")

  const rest: Rest = { left: { v: 1 }, conflicts: [] }
  if (manifest.script) removeScript(root, manifest.script, rest)
  if (manifest.client) removeClient(root, manifest.client, rest)
  const below = appsBelow(root)
  for (const [id, record] of Object.entries(manifest.agents ?? {})) {
    const target = TARGETS.find((candidate) => candidate.id === id)
    if (!target) continue
    const others = below.filter((app) => readManifest(app)?.agents?.[id])
    const isDone =
      others.length > 0
        ? leaveToThose(root, target, others, record, rest)
        : removeAgent(root, target, record, rest)
    if (!isDone) rest.left.agents = { ...rest.left.agents, [id]: record }
  }
  for (const above of targetsAbove(root)) {
    const { id, target, without } = above
    const record = manifest.above?.[id]
    if (!record) continue
    const isDone = without
      ? leaveShared(root, above, without, record, rest)
      : removeAgent(root, target, record, rest)
    if (!isDone) rest.left.above = { ...rest.left.above, [id]: record }
  }
  if (manifest.dependency) removeDependency(root, manifest.dependency, rest)

  if (rest.conflicts.length > 0) {
    writeManifest(root, rest.left)
    console.error(`\nLeft in place:\n- ${rest.conflicts.join("\n- ")}`)
    console.error("Run `hotpaint remove` again afterwards to finish.")
    return false
  }
  deleteManifest(root)
  if (!recorded && readPackage(root).devDependencies?.hotpaint !== undefined) {
    const by = uninstallCommand(findManager(root))
    console.log(withCode(`The package is still installed. Remove it with \`${by}\`.`))
  }
  console.log(green("Hotpaint has been removed."))
  return true
}

const uninstallCommand = (manager: ReturnType<typeof findManager>) =>
  commandsOf("problem" in manager ? "npm" : manager.name).remove

function removeScript(root: string, script: Script, { left, conflicts }: Rest) {
  const file = join(root, "package.json")
  const { previous, managed } = script
  const current = readPackage(root).scripts?.dev
  if (current === managed) {
    writeText(file, setDevScript(readText(file)!, previous))
    console.log(`restored package.json dev script: ${previous}`)
  } else if (current?.includes("hotpaint")) {
    left.script = script
    conflicts.push(`package.json: the dev script was edited. It was "${previous}" before setup.`)
  }
}

function removeClient(root: string, client: Client, { left, conflicts }: Rest) {
  const { file, created } = client
  const path = join(root, file)
  const text = readText(path)
  const result = text === null ? null : cleanClient(file, text)
  if (result?.state === "conflict") {
    left.client = client
    conflicts.push(`${file}: the part of Hotpaint was edited. Delete it by hand.`)
  } else if (result?.state === "removed") {
    if (created && result.text.trim() === "") rmSync(path)
    else writeText(path, result.text)
    console.log(`cleaned ${file}`)
  }
}

/** Take one app out of hooks that others use too. Returns false when the user has to do it. */
function leaveShared(
  root: string,
  { id, app, others }: Above,
  without: Target,
  record: Agent,
  { conflicts }: Rest,
): boolean {
  const { file } = without
  const text = readText(join(root, file))
  if (text === null) return true
  const left = hookFile(without, text)
  if (left === null) {
    if (!text.includes(`'${app}'`)) return true
    conflicts.push(
      `${file}: a Hotpaint hook was edited, and other apps use this file. Take '${app}' out by hand.`,
    )
    return false
  }
  if (left !== text) {
    writeText(join(root, file), left)
    console.log(`cleaned ${file}`)
  }
  for (const other of others) handOn(root, other, id, record)
  return true
}

const MAX_DEPTH = 4

/** The apps in folders of this repository that `init` was run in. None when this is not its top. */
function appsBelow(root: string): string[] {
  if (repositoryOf(root) !== root) return []
  const found: string[] = []
  const visit = (folder: string, depth: number) => {
    let entries
    try {
      entries = readdirSync(folder, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || /^(\.|node_modules$)/.test(entry.name)) continue
      const inner = join(folder, entry.name)
      if (existsSync(join(inner, ".git"))) continue
      if (readManifest(inner)) found.push(inner)
      if (depth < MAX_DEPTH) visit(inner, depth + 1)
    }
  }
  visit(root, 1)
  // The path becomes part of a shell command.
  return found.filter((app) => /^[\w@.+/-]+$/.test(relative(root, app).split(sep).join("/")))
}

/** Apps below use the hooks of this one, so these change into hooks for those apps alone. */
function leaveToThose(
  root: string,
  { id, file }: Target,
  others: string[],
  record: Agent,
  { conflicts }: Rest,
): boolean {
  const text = readText(join(root, file))
  if (text === null) return true
  const apps = others.map((app) => relative(root, app).split(sep).join("/")).toSorted()
  const target = targetsFor(apps).find((candidate) => candidate.id === id)!
  const left = hookFile(target, text)
  if (left === null) {
    conflicts.push(`${file}: a Hotpaint hook was edited, and apps below use it. Delete it by hand.`)
    return false
  }
  writeText(join(root, file), left)
  console.log(`left ${file} to ${apps.join(", ")}`)
  for (const other of others) handOn(root, other, id, record)
  return true
}

/** What was made for the hooks goes with the last app, which has to know of it. */
function handOn(root: string, other: string, id: string, record: Agent) {
  const manifest = readManifest(other)
  if (!manifest) return
  const known = manifest.above?.[id]
  const folders = record.folders.map((folder) => relative(other, join(root, folder)))
  const all = {
    created: record.created || known?.created === true,
    folders: [...new Set([...(known?.folders ?? []), ...folders])],
    createdKeys: [...new Set([...(known?.createdKeys ?? []), ...record.createdKeys])],
  }
  writeManifest(other, { ...manifest, above: { ...manifest.above, [id]: all } })
}

/** Returns false when the user has to look at it. */
function removeAgent(root: string, target: Target, record: Agent, { conflicts }: Rest): boolean {
  const { file } = target
  const path = join(root, file)
  const text = readText(path)
  if (text === null) return true
  const result = withoutHooks(target, text, record)
  if (result.text !== text) {
    // A file of Hotpaint alone has no other use, whoever made it.
    if ((record.created || target.kind === "file") && isEmptyObject(result.text)) {
      rmSync(path)
      for (const folder of record.folders) removeIfEmpty(join(root, folder))
    } else writeText(path, result.text)
    console.log(`cleaned ${file}`)
  }
  if (result.state !== "conflict") return true
  conflicts.push(`${file}: a Hotpaint hook was edited. Delete it by hand.`)
  return false
}

function withoutHooks(target: Target, text: string, record: Agent) {
  if (target.kind === "entries") return removeHooks(text, record.createdKeys, target)
  // A file of our own goes as a whole, unless somebody edited it.
  return sameButApps(text, target.text)
    ? { text: "", state: "removed" }
    : { text, state: "conflict" }
}

function removeDependency(root: string, dependency: Dependency, { left, conflicts }: Rest) {
  // Edited fragments may still import the package.
  if (conflicts.length > 0) {
    left.dependency = dependency
    return
  }
  const current = readPackage(root).devDependencies?.hotpaint
  if (current === undefined) return
  if (current !== dependency.spec) {
    console.log("kept the hotpaint dependency because its version was changed after setup")
    return
  }
  const manager = findManager(root)
  const { ok, output } =
    "problem" in manager ? { ok: false, output: manager.problem } : uninstall(root, manager)
  if (ok) {
    console.log("uninstalled hotpaint")
    return
  }
  left.dependency = dependency
  const by = uninstallCommand(manager)
  conflicts.push(`The package could not be removed. Run \`${by}\`.\n${output}`)
}
