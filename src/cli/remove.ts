import { existsSync, rmdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { isLive, readDiscovery } from "../server/discovery"
import { isEmptyObject, removeClientBlock, removeHooks, setDevScript } from "./managed"
import { deleteManifest, readManifest, writeManifest, type Manifest } from "./manifest"
import { npm, readPackage, readText, UserError, writeText } from "./project"

const SETTINGS = ".claude/settings.local.json"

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

  if (manifest.hooks) {
    const { created, createdFolder, createdKeys } = manifest.hooks
    const path = join(root, SETTINGS)
    const text = readText(path)
    const result = text === null ? null : removeHooks(text, createdKeys)
    if (result && result.text !== text) {
      if (created && isEmptyObject(result.text)) {
        rmSync(path)
        if (createdFolder) removeIfEmpty(join(root, ".claude"))
      } else writeText(path, result.text)
      console.log(`cleaned ${SETTINGS}`)
    }
    if (result?.state === "conflict") {
      left.hooks = manifest.hooks
      conflicts.push(`${SETTINGS}: a Hotpaint hook was edited. Delete it by hand.`)
    }
  }

  if (manifest.dependency) {
    const pkg = readPackage(root)
    const current = pkg.devDependencies?.hotpaint
    if (conflicts.length > 0) {
      // Edited fragments may still import the package.
      left.dependency = manifest.dependency
    } else if (current === manifest.dependency.spec) {
      const result = npm(root, ["uninstall", "hotpaint"])
      if (result.ok) console.log("uninstalled hotpaint")
      else {
        left.dependency = manifest.dependency
        conflicts.push(`npm uninstall failed. Run \`npm uninstall hotpaint\`.\n${result.output}`)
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
  console.error(`\nLeft in place because you changed it:\n- ${conflicts.join("\n- ")}`)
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
