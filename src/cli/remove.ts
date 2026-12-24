import { existsSync, rmdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { isLive, readDiscovery } from "../server/discovery"
import { TARGETS, type Target } from "./agents"
import { cleanClient, findClient, WRAPPER } from "./frameworks"
import { hookState, isEmptyObject, missingHookKeys, removeHooks, setDevScript } from "./managed"
import { deleteManifest, readManifest, writeManifest, type Manifest } from "./manifest"
import { commandsOf, findManager, uninstall } from "./packages"
import { parentsOf, readPackage, readText, UserError, writeText } from "./project"

/**
 * What can be told without the record of `init`, which is not shared: in another clone of the
 * project the script and the client file are there, and the record is not. Only what reads
 * exactly as Hotpaint writes it counts. The package is left to the user.
 */
function findSetup(root: string): Manifest | null {
  const manifest: Manifest = { v: 1 }
  const dev = readPackage(root).scripts?.dev
  if (dev?.startsWith(WRAPPER))
    manifest.script = { previous: dev.slice(WRAPPER.length), managed: dev }
  const file = findClient(root)
  if (file) manifest.client = { file, created: true }
  for (const target of TARGETS) {
    if (!["ready", "outdated"].includes(hookState(target, readText(join(root, target.file)))))
      continue
    const createdKeys = target.kind === "entries" ? missingHookKeys("", target) : []
    manifest.agents = {
      ...manifest.agents,
      [target.id]: { created: true, folders: parentsOf(target.file), createdKeys },
    }
  }
  return manifest.script || manifest.client || manifest.agents ? manifest : null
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
  for (const [id, record] of Object.entries(manifest.agents ?? {}))
    removeAgent(root, id, record, rest)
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
    console.log(`The package is still installed. Remove it with \`${by}\`.`)
  }
  console.log("Hotpaint is removed.")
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

function removeAgent(root: string, id: string, record: Agent, { left, conflicts }: Rest) {
  const target = TARGETS.find((candidate) => candidate.id === id)
  if (!target) return
  const { file } = target
  const path = join(root, file)
  const text = readText(path)
  if (text === null) return
  const result = withoutHooks(target, text, record)
  if (result.text !== text) {
    if (record.created && isEmptyObject(result.text)) {
      rmSync(path)
      for (const folder of record.folders) removeIfEmpty(join(root, folder))
    } else writeText(path, result.text)
    console.log(`cleaned ${file}`)
  }
  if (result.state === "conflict") {
    left.agents = { ...left.agents, [id]: record }
    conflicts.push(`${file}: a Hotpaint hook was edited. Delete it by hand.`)
  }
}

function withoutHooks(target: Target, text: string, record: Agent) {
  if (target.kind === "entries") return removeHooks(text, record.createdKeys, target)
  // A file of our own goes as a whole, unless somebody edited it.
  return text === target.text ? { text: "", state: "removed" } : { text, state: "conflict" }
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

function removeIfEmpty(folder: string) {
  try {
    if (existsSync(folder)) rmdirSync(folder)
  } catch {
    // Not empty: it belongs to the user now.
  }
}
