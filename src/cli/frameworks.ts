import { existsSync } from "node:fs"
import { basename, join } from "node:path"
import {
  addClientBlock,
  addHooks,
  CLIENT_BLOCK,
  hasClientBlock,
  removeClientBlock,
  upgradeClientBlock,
  type Removal,
} from "./managed"
import { CLAUDE } from "./agents"
import type { Manifest } from "./manifest"
import { findPackage, parseNextDev, readText, type PackageJson } from "./project"
import { addVitePlugin, hasVitePlugin, isViteReady, removeVitePlugin, viteConfigs } from "./vite"

export const WRAPPER = "hotpaint dev -- "

export type Edit = { file: string; before: string | null; after: string }
/** What has to change for the page to load Hotpaint, or why that cannot be done. */
export type Wiring =
  | { edits: Edit[]; script: Manifest["script"] | null; client: Manifest["client"] | null }
  | { problem: string }

/** Everything about a framework that `init`, `doctor` and `remove` have to know. */
export type Framework = {
  title: string
  /** Why this version or kind of app does not work. Null when it does. */
  refuse(root: string, version: string, pkg: PackageJson): string | null
  wire(root: string, pkg: PackageJson): Wiring
  /** Lines for `doctor`: whether each part is in place. */
  inspect(root: string, pkg: PackageJson): { ok: boolean; text: string }[]
  /** The steps of a setup by hand, after the package is installed. */
  steps: string[]
}

const indented = (text: string) => text.replace(/^/gm, "   ")

const clientFiles = (root: string) =>
  ["", "src/"].flatMap((folder) =>
    ["ts", "tsx", "js", "jsx"]
      .map((extension) => `${folder}instrumentation-client.${extension}`)
      .filter((file) => existsSync(join(root, file))),
  )

const routerFolder = (root: string) =>
  ["", "src/"].find((folder) =>
    ["app", "pages"].some((router) => existsSync(join(root, folder, router))),
  )

const next: Framework = {
  title: "Next.js",
  refuse(root, version) {
    // The first version that loads instrumentation-client.
    const [major = 0, minor = 0] = version.split(".").map(Number)
    if (major !== 16 && !(major === 15 && minor >= 3))
      return `Found Next.js ${version}; versions 15.3 to 16 are supported.`
    if (routerFolder(root) === undefined) return "Found no app or pages folder here or in src."
    return null
  },
  wire(root, pkg) {
    const dev = pkg.scripts?.dev
    if (dev === undefined) return { problem: "There is no dev script in package.json." }
    const wrapped = dev.startsWith(WRAPPER)
    if (!parseNextDev(wrapped ? dev.slice(WRAPPER.length) : dev))
      return {
        problem: wrapped
          ? `Cannot read the dev script: ${dev}`
          : `The dev script is not a plain \`next dev\`: ${dev}`,
      }
    const script = wrapped ? null : { previous: dev, managed: WRAPPER + dev }

    const clients = clientFiles(root)
    if (clients.length > 1)
      return { problem: `Found more than one client file: ${clients.join(", ")}.` }
    const extension = existsSync(join(root, "tsconfig.json")) ? "ts" : "js"
    const file = clients[0] ?? `${routerFolder(root)}instrumentation-client.${extension}`
    const before = readText(join(root, file))
    if (before === null || !hasClientBlock(before))
      return {
        script,
        edits: [{ file, before, after: addClientBlock(before ?? "") }],
        client: { file, created: before === null },
      }
    if (removeClientBlock(before).state === "conflict")
      return { problem: `${file} already has an edited Hotpaint block.` }
    const after = upgradeClientBlock(before)
    return { script, edits: after === before ? [] : [{ file, before, after }], client: null }
  },
  inspect(root, pkg) {
    const wrapped = Object.values(pkg.scripts ?? {}).some((script) =>
      /\bhotpaint dev -- next dev\b/.test(script),
    )
    const client = clientFiles(root).find((file) =>
      hasClientBlock(readText(join(root, file)) ?? ""),
    )
    return [
      {
        ok: wrapped,
        text: wrapped
          ? "A script starts Next.js through Hotpaint"
          : "No script starts Next.js through Hotpaint",
      },
      {
        ok: client !== undefined,
        text: client ? `${client} loads Hotpaint` : "The page does not load Hotpaint",
      },
    ]
  },
  steps: [
    "In the script that starts Next.js, put `hotpaint dev --` before `next dev`.",
    `Add this to instrumentation-client.ts next to your app or pages folder:\n\n${indented(CLIENT_BLOCK)}\n`,
  ],
}

const VITE_MAJORS = [6, 7, 8]

const vite: Framework = {
  title: "Vite",
  refuse(root, version, pkg) {
    if (!VITE_MAJORS.includes(Number.parseInt(version, 10)))
      return `Found Vite ${version}; only versions ${VITE_MAJORS.join(", ")} are supported.`
    if (!["react", "vue", "svelte"].some((name) => declares(pkg, name)))
      return "With Vite, React, Vue and Svelte are supported so far."
    if (!existsSync(join(root, "index.html")))
      return "There is no index.html here; frameworks that render on a server with Vite are not supported yet."
    return null
  },
  wire(root) {
    const files = viteConfigs(root)
    if (files.length !== 1)
      return {
        problem:
          files.length === 0
            ? "Found no vite.config file that is a module."
            : `Found more than one config: ${files.join(", ")}.`,
      }
    const file = files[0]!
    const before = readText(join(root, file))!
    if (isViteReady(before)) return { script: null, edits: [], client: null }
    const after = hasVitePlugin(before) ? null : addVitePlugin(before)
    if (after === null) return { problem: `Cannot tell where the plugins go in ${file}.` }
    return { script: null, edits: [{ file, before, after }], client: { file, created: false } }
  },
  inspect(root) {
    const file = viteConfigs(root).find((name) => isViteReady(readText(join(root, name))!))
    return [
      {
        ok: file !== undefined,
        text: file ? `${file} loads Hotpaint` : "The page does not load Hotpaint",
      },
    ]
  },
  steps: [
    'In vite.config.ts, add `import hotpaint from "hotpaint/vite"` and put `hotpaint()` into `plugins`.',
  ],
}

const declares = (pkg: PackageJson, name: string) =>
  (pkg.dependencies?.[name] ?? pkg.devDependencies?.[name]) !== undefined

export type App = { framework: Framework; version: string }

/** The app as far as it matters here, or why it is not supported. */
export function appOf(
  root: string,
  pkg: PackageJson,
  installCommand: string,
): App | { problem: string; framework: Framework; absent?: true } {
  // In a workspace the packages of other apps can be found from here too, so what this app
  // asks for decides.
  const [name, framework] =
    declares(pkg, "vite") && !declares(pkg, "next")
      ? (["vite", vite] as const)
      : (["next", next] as const)
  const version = findPackage(root, name)?.version
  if (version === undefined)
    return {
      problem: declares(pkg, name)
        ? `${framework.title} is not installed here. Run \`${installCommand}\` first.`
        : "Found neither Next.js nor Vite here. Run this in the folder of your app, with its packages installed.",
      framework,
      absent: true,
    }
  const problem = framework.refuse(root, version, pkg)
  return problem === null ? { framework, version } : { problem, framework }
}

/** How to set up by hand. */
export function stepsOf(framework: Framework, add: string): string {
  const steps = [
    `${add} hotpaint`,
    ...framework.steps,
    `For Claude Code, merge this into ${CLAUDE.file}:\n\n${indented(addHooks("").text.trimEnd())}\n`,
    "For other agents, start them with `hotpaint run --`, as in `hotpaint run -- codex`.",
  ]
  return steps.map((step, index) => `${index + 1}. ${step}`).join("\n")
}

/** The file that loads Hotpaint into the page, whatever the framework is. */
export const findClient = (root: string): string | undefined =>
  [...clientFiles(root), ...viteConfigs(root)].find((file) => {
    const text = readText(join(root, file)) ?? ""
    return isVite(file) ? hasVitePlugin(text) : hasClientBlock(text)
  })

const isVite = (file: string) => basename(file).startsWith("vite.config.")

export const cleanClient = (file: string, text: string): Removal =>
  isVite(file) ? removeVitePlugin(text) : removeClientBlock(text)
