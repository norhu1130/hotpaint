import { build } from "esbuild"
import { chmod, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const { version } = JSON.parse(await readFile(`${root}/package.json`, "utf8"))

await rm(`${root}/dist`, { recursive: true, force: true })

/** @satisfies {import("esbuild").BuildOptions} */
const shared = {
  absWorkingDir: root,
  bundle: true,
  metafile: true,
  logLevel: "warning",
  legalComments: "inline",
}
/** @type {import("esbuild").BuildOptions} */
const node = { ...shared, platform: "node", format: "cjs", target: "node20" }

const results = await Promise.all([
  // platform=browser makes any accidental Node built-in import a build error.
  build({
    ...shared,
    entryPoints: ["src/runtime/client.ts"],
    outfile: "dist/client.js",
    platform: "browser",
    format: "esm",
    target: "es2022",
  }),
  build({
    ...node,
    entryPoints: ["src/cli/index.ts"],
    outfile: "dist/cli.cjs",
    banner: { js: "#!/usr/bin/env node" },
    define: { __HOTPAINT_VERSION__: JSON.stringify(version) },
    // Optional native accelerators that ws loads inside try/catch.
    external: ["bufferutil", "utf-8-validate"],
    // Prefer jsonc-parser's ESM build: its UMD build hides requires from esbuild.
    mainFields: ["module", "main"],
  }),
  // Runs in the browser that `hotpaint review` starts, and never in the app of a user.
  build({
    ...shared,
    entryPoints: ["src/review/page.ts"],
    outfile: "dist/review.js",
    platform: "browser",
    format: "iife",
    target: "es2022",
  }),
  build({ ...node, entryPoints: ["src/hooks/hook.ts"], outfile: "dist/hook.cjs" }),
  build({
    ...node,
    entryPoints: ["src/hooks/opencode.ts"],
    outfile: "dist/opencode.cjs",
    // The plugin is the module itself.
    footer: { js: "module.exports = module.exports.default" },
  }),
  build({
    ...node,
    entryPoints: ["src/vite/index.ts"],
    outfile: "dist/vite.cjs",
    external: ["bufferutil", "utf-8-validate"],
    mainFields: ["module", "main"],
    footer: { js: "module.exports = module.exports.default" },
  }),
  build({
    ...node,
    entryPoints: ["src/nuxt/index.ts"],
    outfile: "dist/nuxt.cjs",
    footer: { js: "module.exports = module.exports.default" },
    plugins: [
      {
        name: "the plugin for Vite is a file next to it",
        setup(builder) {
          builder.onResolve({ filter: /^\.\.\/vite$/ }, () => ({
            path: "./vite.cjs",
            external: true,
          }))
        },
      },
    ],
  }),
])

// The licenses of bundled packages ask for their notice in every copy.
const bundled = new Set()
for (const { metafile } of results)
  for (const { inputs } of Object.values(metafile.outputs))
    for (const [path, { bytesInOutput }] of Object.entries(inputs)) {
      const name = /.*node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path)
      if (name && bytesInOutput > 0) bundled.add(name[0])
    }
const notices = []
for (const path of [...bundled].toSorted((a, b) => a.localeCompare(b))) {
  const folder = `${root}/${path}`
  const {
    name,
    version: release,
    license,
  } = JSON.parse(await readFile(`${folder}package.json`, "utf8"))
  const file = (await readdir(folder)).find((entry) => /^licen[cs]e/i.test(entry))
  if (!file) throw new Error(`${name} is bundled but has no license file`)
  const text = (await readFile(`${folder}${file}`, "utf8")).trim()
  notices.push(`${name} ${release} (${license})\n\n${text}\n`)
}
await writeFile(
  `${root}/dist/THIRD_PARTY_LICENSES.txt`,
  `Hotpaint contains code of these packages.\n\n${notices.join(`\n${"-".repeat(72)}\n\n`)}`,
)

await writeFile(`${root}/dist/client.d.ts`, "export {}\n")
await writeFile(
  `${root}/dist/vite.d.ts`,
  `type Options = {
  /** More folders to watch, from the folder of the app, such as the templates of a backend. */
  watch?: string[]
}
declare function hotpaint(options?: Options): { name: string; apply: "serve" }
declare namespace hotpaint {
  /** Adds the plugin to a config of any kind: an object, a promise or a function. */
  function wrap<T>(config: T, options?: Options): T
}
export default hotpaint
`,
)
await writeFile(
  `${root}/dist/nuxt.d.ts`,
  "export default function hotpaint(options: unknown, nuxt: unknown): void\n",
)
await chmod(`${root}/dist/cli.cjs`, 0o755)
