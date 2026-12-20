import { build } from "esbuild"
import { chmod, readFile, rm, writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const { version } = JSON.parse(await readFile(`${root}/package.json`, "utf8"))

await rm(`${root}/dist`, { recursive: true, force: true })

const shared = { absWorkingDir: root, bundle: true, logLevel: "warning", legalComments: "inline" }
const node = { ...shared, platform: "node", format: "cjs", target: "node20" }

await Promise.all([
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
  build({ ...node, entryPoints: ["src/hooks/claude.ts"], outfile: "dist/hook.cjs" }),
])

await writeFile(`${root}/dist/client.d.ts`, "export {}\n")
await chmod(`${root}/dist/cli.cjs`, 0o755)
