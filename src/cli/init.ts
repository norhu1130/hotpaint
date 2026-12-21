import { existsSync, mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import {
  addClientBlock,
  addHooks,
  CLIENT_BLOCK,
  hookEntry,
  HOOK_EVENTS,
  hasClientBlock,
  missingHookKeys,
  parseSettings,
  removeClientBlock,
  setDevScript,
} from "./managed"
import { deleteManifest, readManifest, writeManifest, type Manifest } from "./manifest"
import {
  findNext,
  npm,
  parseNextDev,
  readPackage,
  readText,
  UserError,
  writeText,
  type PackageJson,
} from "./project"

const WRAPPER = "hotpaint dev -- "
const SETTINGS = ".claude/settings.local.json"

type Edit = { file: string; before: string | null; after: string }
export type InitOptions = { dryRun: boolean; from: string }

const dependencyOf = (pkg: PackageJson) =>
  pkg.devDependencies?.hotpaint ?? pkg.dependencies?.hotpaint

function manual(reason: string): UserError {
  return new UserError(
    [
      `${reason} Nothing was changed. To set up by hand:`,
      "",
      "1. npm install -D hotpaint",
      "2. In the script that starts Next.js, put `hotpaint dev --` before `next dev`.",
      "3. Add this to instrumentation-client.ts next to your app folder:",
      "",
      CLIENT_BLOCK.replace(/^/gm, "   "),
      "",
      `4. Merge this into ${SETTINGS}:`,
      "",
      JSON.stringify(
        { hooks: Object.fromEntries(HOOK_EVENTS.map((event) => [event, [hookEntry(event)]])) },
        null,
        2,
      ).replace(/^/gm, "   "),
    ].join("\n"),
  )
}

/** Work out every edit first. Any doubt stops here, before a single write. */
function plan(root: string) {
  const pkg = readPackage(root)
  for (const [lock, name] of [
    ["pnpm-lock.yaml", "pnpm"],
    ["yarn.lock", "Yarn"],
    ["bun.lock", "Bun"],
    ["bun.lockb", "Bun"],
  ] as const)
    if (existsSync(join(root, lock)))
      throw manual(`This project uses ${name}; only npm is supported.`)

  const next = findNext(root)
  if (!next) throw new UserError("Next.js is not installed here. Run `npm install` first.")
  if (Number.parseInt(next.version, 10) !== 16)
    throw manual(`Found Next.js ${next.version}; only version 16 is supported.`)
  const base = existsSync(join(root, "app"))
    ? ""
    : existsSync(join(root, "src/app"))
      ? "src/"
      : null
  if (base === null)
    throw manual("No app or src/app folder found; only the App Router is supported.")

  const edits: Edit[] = []
  const manifest: Manifest = { ...readManifest(root), v: 1 }

  const dev = pkg.scripts?.dev
  if (dev === undefined) throw manual("There is no dev script in package.json.")
  if (dev.startsWith(WRAPPER)) {
    if (!parseNextDev(dev.slice(WRAPPER.length))) throw manual(`Cannot read the dev script: ${dev}`)
  } else {
    if (!parseNextDev(dev)) throw manual(`The dev script is not a plain \`next dev\`: ${dev}`)
    manifest.script = { previous: dev, managed: WRAPPER + dev }
  }

  const clients = ["", "src/"].flatMap((folder) =>
    ["ts", "tsx", "js", "jsx"]
      .map((extension) => `${folder}instrumentation-client.${extension}`)
      .filter((file) => existsSync(join(root, file))),
  )
  if (clients.length > 1) throw manual(`Found more than one client file: ${clients.join(", ")}.`)
  const extension = existsSync(join(root, "tsconfig.json")) ? "ts" : "js"
  const client = clients[0] ?? `${base}instrumentation-client.${extension}`
  const clientText = readText(join(root, client))
  if (clientText === null || !hasClientBlock(clientText)) {
    edits.push({ file: client, before: clientText, after: addClientBlock(clientText ?? "") })
    manifest.client = { file: client, created: clientText === null }
  } else if (removeClientBlock(clientText).state === "conflict")
    throw manual(`${client} already has an edited Hotpaint block.`)

  const settingsText = readText(join(root, SETTINGS))
  if (settingsText !== null && settingsText.trim() !== "" && !parseSettings(settingsText))
    throw manual(`${SETTINGS} is not valid JSON.`)
  const hooks = addHooks(settingsText ?? "")
  if (hooks.conflict) throw manual(`${SETTINGS} has hooks that cannot be merged safely.`)
  // Also when nothing was added: an entry of an earlier version is replaced in place.
  if (hooks.text !== (settingsText ?? "")) {
    edits.push({ file: SETTINGS, before: settingsText, after: hooks.text })
    manifest.hooks ??= {
      created: settingsText === null,
      createdFolder: !existsSync(join(root, ".claude")),
      createdKeys: missingHookKeys(settingsText ?? ""),
    }
  }
  const script = dev.startsWith(WRAPPER) ? null : manifest.script!
  return { pkg, edits, manifest, script, disabled: hooksDisabled(root) }
}

function hooksDisabled(root: string): boolean {
  return [SETTINGS, ".claude/settings.json"].some(
    (file) => parseSettings(readText(join(root, file)) ?? "{}")?.disableAllHooks === true,
  )
}

/** Every inserted line is new, so a plain listing is an exact diff. */
function printDiff({ file, before, after }: Edit) {
  console.log(`\n${before === null ? "create" : "update"} ${file}`)
  const old = (before ?? "").split(/\r?\n/)
  const lines = after.split(/\r?\n/)
  let start = 0
  while (start < old.length && old[start] === lines[start]) start++
  let end = 0
  while (end < old.length - start && old.at(-1 - end) === lines.at(-1 - end)) end++
  for (const line of old.slice(start, old.length - end)) if (line) console.log(`  - ${line}`)
  for (const line of lines.slice(start, lines.length - end)) if (line) console.log(`  + ${line}`)
}

export function init(root: string, options: InitOptions) {
  const { pkg, edits, manifest, script, disabled } = plan(root)
  const install = dependencyOf(pkg) === undefined

  if (!install && !script && edits.length === 0) {
    console.log("Hotpaint is already set up. Nothing to change.")
    return
  }
  if (install) console.log(`install ${options.from} as a dev dependency`)
  if (script) {
    console.log("\nupdate package.json")
    console.log(`  - "dev": "${script.previous}"`)
    console.log(`  + "dev": "${script.managed}"`)
  }
  edits.forEach(printDiff)
  if (options.dryRun) {
    console.log("\nDry run. Nothing was changed.")
    return
  }

  const touched = ["package.json", "package-lock.json", ...edits.map((edit) => edit.file)]
  const originals = new Map(touched.map((file) => [file, readText(join(root, file))]))
  const hadManifest = readManifest(root)
  const hadClaudeFolder = existsSync(join(root, ".claude"))
  let installed = false
  try {
    if (install) {
      const result = npm(root, ["install", "--save-dev", options.from])
      if (!result.ok) throw new UserError(`npm install failed.\n${result.output}`)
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
      if (file === SETTINGS) mkdirSync(join(root, ".claude"), { recursive: true })
      writeText(join(root, file), after)
    }
  } catch (error) {
    const failed: string[] = []
    const attempt = (label: string, action: () => void) => {
      try {
        action()
      } catch {
        failed.push(label)
      }
    }
    if (installed) attempt("node_modules/hotpaint", () => void npm(root, ["uninstall", "hotpaint"]))
    for (const [file, text] of originals)
      attempt(file, () =>
        text === null
          ? rmSync(join(root, file), { force: true })
          : writeText(join(root, file), text),
      )
    if (!hadClaudeFolder)
      attempt(".claude", () => rmSync(join(root, ".claude"), { recursive: true, force: true }))
    attempt(".hotpaint", () =>
      hadManifest ? writeManifest(root, hadManifest) : deleteManifest(root),
    )
    const reason = error instanceof Error ? error.message : String(error)
    throw new UserError(
      failed.length === 0
        ? `${reason}\nAll changes were rolled back.`
        : `${reason}\nRollback was incomplete. Check these by hand: ${failed.join(", ")}`,
    )
  }

  console.log("\nDone. Start your app with `npm run dev`.")
  if (disabled)
    console.log(
      "Claude Code hooks are turned off in this project (disableAllHooks), so edits stay unnamed.",
    )
}
