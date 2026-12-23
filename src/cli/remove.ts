import { existsSync, rmdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { isLive, readDiscovery } from "../server/discovery"
import { TARGETS } from "./agents"
import { isEmptyObject, removeClientBlock, removeHooks, setDevScript } from "./managed"
import { deleteManifest, readManifest, writeManifest, type Manifest } from "./manifest"
import { commandsOf, findManager, uninstall } from "./packages"
import { readPackage, readText, UserError, writeText } from "./project"

/** Undo only what `init` recorded. Returns false when something needs the user's attention. */
export async function remove(root: string): Promise<boolean> {
  const manifest = readManifest(root)
  if (!manifest) {
    console.log("No Hotpaint setup found here. Nothing to remove.")
    return true
  }
  const running = readDiscovery(root)
  if (running && (await isLive(running)))
    throw new UserError("The dev server is running. Stop it first, then run this again.")

  const left: Manifest = { v: 1 }
  const conflicts: string[] = []

  if (manifest.script) {
    const file = join(root, "package.json")
    const { previous, managed } = manifest.script
    const current = readPackage(root).scripts?.dev
    if (current === managed) {
      writeText(file, setDevScript(readText(file)!, previous))
      console.log(`restored package.json dev script: ${previous}`)
    } else if (current?.includes("hotpaint")) {
      left.script = manifest.script
      conflicts.push(`package.json: the dev script was edited. It was "${previous}" before setup.`)
    }
  }

  if (manifest.client) {
    const { file, created } = manifest.client
    const path = join(root, file)
    const text = readText(path)
    const result = text === null ? null : removeClientBlock(text)
    if (result?.state === "conflict") {
      left.client = manifest.client
      conflicts.push(`${file}: the Hotpaint block was edited. Delete it by hand.`)
    } else if (result?.state === "removed") {
      if (created && result.text.trim() === "") rmSync(path)
      else writeText(path, result.text)
      console.log(`cleaned ${file}`)
    }
  }

  for (const [id, record] of Object.entries(manifest.agents ?? {})) {
    const target = TARGETS.find((candidate) => candidate.id === id)
    if (!target) continue
    const { file } = target
    const path = join(root, file)
    const text = readText(path)
    if (text === null) continue
    const result =
      target.kind === "entries"
        ? removeHooks(text, record.createdKeys, target)
        : text === target.text
          ? { text: "", state: "removed" as const }
          : { text, state: "conflict" as const }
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

  if (manifest.dependency) {
    const pkg = readPackage(root)
    const current = pkg.devDependencies?.hotpaint
    if (conflicts.length > 0) {
      // Edited fragments may still import the package.
      left.dependency = manifest.dependency
    } else if (current === manifest.dependency.spec) {
      const manager = findManager(root)
      const result =
        "problem" in manager ? { ok: false, output: manager.problem } : uninstall(root, manager)
      if (result.ok) console.log("uninstalled hotpaint")
      else {
        left.dependency = manifest.dependency
        const by = commandsOf("problem" in manager ? "npm" : manager.name).remove
        conflicts.push(`The package could not be removed. Run \`${by}\`.\n${result.output}`)
      }
    } else if (current !== undefined)
      console.log("kept the hotpaint dependency because its version was changed after setup")
  }

  if (conflicts.length === 0) {
    deleteManifest(root)
    console.log("Hotpaint is removed.")
    return true
  }
  writeManifest(root, left)
  console.error(`\nLeft in place:\n- ${conflicts.join("\n- ")}`)
  console.error("Run `hotpaint remove` again afterwards to finish.")
  return false
}

function removeIfEmpty(folder: string) {
  try {
    if (existsSync(folder)) rmdirSync(folder)
  } catch {
    // Not empty: it belongs to the user now.
  }
}
