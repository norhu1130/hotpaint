import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { CLAUDE, pickAgents, TARGETS, titleOf, usedAgents, type Target } from "./agents"
import { askAgents, askToApply, canAsk } from "./ask"
import {
  addClientBlock,
  addHooks,
  CLIENT_BLOCK,
  hasClientBlock,
  hookFile,
  hookState,
  missingHookKeys,
  parseSettings,
  removeClientBlock,
  setDevScript,
} from "./managed"
import { deleteManifest, readManifest, writeManifest, type Manifest } from "./manifest"
import { commandsOf, findManager, install, uninstall, type Manager } from "./packages"
import {
  findNext,
  parseNextDev,
  readPackage,
  readText,
  UserError,
  writeText,
  type PackageJson,
} from "./project"

const WRAPPER = "hotpaint dev -- "

type Edit = { file: string; before: string | null; after: string }
export type InitOptions = {
  dryRun: boolean
  from: string
  /** Names separated by commas, or `all`. Without it, the agents that are in use. */
  agents?: string
  /** Do not ask, even at a terminal. */
  yes: boolean
}

const dependencyOf = (pkg: PackageJson) =>
  pkg.devDependencies?.hotpaint ?? pkg.dependencies?.hotpaint

function manual(reason: string, say = commandsOf("npm")): UserError {
  return new UserError(
    [
      `${reason} Nothing was changed. To set up by hand:`,
      "",
      `1. ${say.add} hotpaint`,
      "2. In the script that starts Next.js, put `hotpaint dev --` before `next dev`.",
      "3. Add this to instrumentation-client.ts next to your app folder:",
      "",
      CLIENT_BLOCK.replace(/^/gm, "   "),
      "",
      `4. For Claude Code, merge this into ${CLAUDE.file}:`,
      "",
      addHooks("").text.trimEnd().replace(/^/gm, "   "),
      "",
      "5. For other agents, start them with `hotpaint run --`, as in `hotpaint run -- codex`.",
    ].join("\n"),
  )
}

/** The app as far as it matters here, or why it is not supported. */
export function supportOf(
  root: string,
  installCommand: string,
): { version: string; base: "" | "src/" } | { problem: string; absent?: true } {
  const next = findNext(root)
  if (!next)
    return {
      problem: `Next.js is not installed here. Run \`${installCommand}\` first.`,
      absent: true,
    }
  const { version } = next
  if (Number.parseInt(version, 10) !== 16)
    return { problem: `Found Next.js ${version}; only version 16 is supported.` }
  if (existsSync(join(root, "app"))) return { version, base: "" }
  if (existsSync(join(root, "src/app"))) return { version, base: "src/" }
  return { problem: "No app or src/app folder found; only the App Router is supported." }
}

export const clientFiles = (root: string) =>
  ["", "src/"].flatMap((folder) =>
    ["ts", "tsx", "js", "jsx"]
      .map((extension) => `${folder}instrumentation-client.${extension}`)
      .filter((file) => existsSync(join(root, file))),
  )

function managerOf(root: string): Manager {
  const manager = findManager(root)
  if ("problem" in manager) throw manual(manager.problem)
  return manager
}

/** Work out every edit first. Any doubt stops here, before a single write. */
function plan(root: string, targets: Target[], manager: Manager) {
  const pkg = readPackage(root)
  const say = commandsOf(manager.name)
  const support = supportOf(root, say.install)
  if ("problem" in support)
    throw support.absent ? new UserError(support.problem) : manual(support.problem, say)
  const { base } = support

  const edits: Edit[] = []
  const manifest: Manifest = { ...readManifest(root), v: 1 }

  const dev = pkg.scripts?.dev
  if (dev === undefined) throw manual("There is no dev script in package.json.", say)
  if (dev.startsWith(WRAPPER)) {
    if (!parseNextDev(dev.slice(WRAPPER.length)))
      throw manual(`Cannot read the dev script: ${dev}`, say)
  } else {
    if (!parseNextDev(dev)) throw manual(`The dev script is not a plain \`next dev\`: ${dev}`, say)
    manifest.script = { previous: dev, managed: WRAPPER + dev }
  }

  const clients = clientFiles(root)
  if (clients.length > 1)
    throw manual(`Found more than one client file: ${clients.join(", ")}.`, say)
  const extension = existsSync(join(root, "tsconfig.json")) ? "ts" : "js"
  const client = clients[0] ?? `${base}instrumentation-client.${extension}`
  const clientText = readText(join(root, client))
  if (clientText === null || !hasClientBlock(clientText)) {
    edits.push({ file: client, before: clientText, after: addClientBlock(clientText ?? "") })
    manifest.client = { file: client, created: clientText === null }
  } else if (removeClientBlock(clientText).state === "conflict")
    throw manual(`${client} already has an edited Hotpaint block.`, say)

  const ready: Target[] = []
  const skipped: string[] = []
  for (const target of targets) {
    const { id, file } = target
    const text = readText(join(root, file))
    const after = hookFile(target, text)
    if (after === null) {
      const reason = `${file} has contents that Hotpaint cannot merge with safely.`
      if (id === "claude") throw manual(reason, say)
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
  const script = dev.startsWith(WRAPPER) ? null : manifest.script!
  return { pkg, edits, manifest, script, ready, skipped, disabled: hooksDisabled(root) }
}

/** Folders on the way to a file that do not exist yet, the deepest first. */
function missingFolders(root: string, file: string): string[] {
  const folders: string[] = []
  for (let folder = dirname(file); folder !== "."; folder = dirname(folder))
    if (!existsSync(join(root, folder))) folders.push(folder)
  return folders
}

export function hooksDisabled(root: string): boolean {
  return [CLAUDE.file, ".claude/settings.json"].some(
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

/** Returns false when the user decided against it. */
export async function init(root: string, options: InitOptions): Promise<boolean> {
  const picked = options.agents === undefined ? null : pickAgents(options.agents)
  if (picked && "unknown" in picked)
    throw new UserError(
      `Unknown agent: ${picked.unknown || "(none)"}. Use all, or any of ` +
        `${TARGETS.map(({ id }) => id).join(", ")}. Start other agents with \`hotpaint run --\`.`,
    )
  readPackage(root)
  const manager = managerOf(root)
  const say = commandsOf(manager.name)
  const asking = !options.yes && !options.dryRun && canAsk()
  const cancelled = () => {
    console.log("Nothing was changed.")
    return false
  }

  let targets = picked?.targets ?? usedAgents(root)
  if (asking && !picked) {
    // An app that is not supported is refused before any question.
    plan(root, targets, manager)
    const isSetUp = (target: Target) =>
      ["ready", "outdated"].includes(hookState(target, readText(join(root, target.file))))
    const connected = TARGETS.filter(isSetUp)
    const offered = TARGETS.filter((target) => !connected.includes(target))
    if (connected.length > 0) console.log(`Already connected: ${connected.map(titleOf).join(", ")}`)
    // On a second run, the ones that were left out before are not suggested again.
    const suggested = connected.length > 0 ? [] : targets
    const chosen = offered.length > 0 ? await askAgents(offered, suggested) : []
    if (!chosen) return cancelled()
    targets = [...connected, ...chosen]
  }
  const { pkg, edits, manifest, script, ready, skipped, disabled } = plan(root, targets, manager)
  const missing = dependencyOf(pkg) === undefined

  if (!missing && !script && edits.length === 0) {
    console.log("Hotpaint is already set up. Nothing to change.")
    for (const line of skipped) console.log(line)
    return true
  }
  if (missing) console.log(`install ${options.from} as a dev dependency with ${manager.name}`)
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
  if (brief.length > 0) {
    console.log("\ncreate the hooks of your agents (--dry-run shows their contents)")
    for (const { file } of brief) console.log(`  + ${file}`)
  }
  if (options.dryRun) {
    console.log("\nDry run. Nothing was changed.")
    return true
  }
  if (asking) {
    console.log()
    if (!(await askToApply())) return cancelled()
  }

  const touched = [
    ...["package.json", ...edits.map((edit) => edit.file)].map((file) => join(root, file)),
    ...(missing ? manager.files : []),
  ]
  // As bytes, because one of the lockfiles is not text.
  const originals = new Map(
    touched.map((file) => [file, existsSync(file) ? readFileSync(file) : null]),
  )
  const hadManifest = readManifest(root)
  const madeFolders = edits.flatMap(({ file }) => missingFolders(root, file))
  let installed = false
  try {
    if (missing) {
      console.log(`\nInstalling with ${manager.name} ...`)
      const result = install(root, manager, options.from)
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
    const attempt = (label: string, action: () => void) => {
      try {
        action()
      } catch {
        failed.push(label)
      }
    }
    if (installed) attempt("node_modules/hotpaint", () => void uninstall(root, manager))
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
    const reason = error instanceof Error ? error.message : String(error)
    throw new UserError(
      failed.length === 0
        ? `${reason}\nAll changes were rolled back.`
        : `${reason}\nRollback was incomplete. Check these by hand: ${failed.join(", ")}`,
    )
  }

  console.log(`\nConnected agents: ${ready.map(titleOf).join(", ")}`)
  for (const line of [...skipped, ...ready.flatMap(({ note }) => note ?? [])])
    console.log(`- ${line}`)
  console.log(`\nDone. Start your app with \`${say.dev}\`.`)
  console.log(`If a cue does not show up, \`${say.hotpaint} doctor\` tells why.`)
  if (disabled)
    console.log(
      "Claude Code hooks are turned off in this project (disableAllHooks), so edits stay unnamed.",
    )
  return true
}
