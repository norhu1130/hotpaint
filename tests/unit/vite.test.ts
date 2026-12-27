import { writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { addVitePlugin, isViteReady, removeVitePlugin } from "../../src/cli/vite"
import { isLive, readDiscovery } from "../../src/server/discovery"
import hotpaint, { pagesOf } from "../../src/vite"
import { tempFolder } from "./folder"

const HEAD = 'import { defineConfig } from "vite"\nimport react from "@vitejs/plugin-react"\n\n'

describe("the config of Vite", () => {
  for (const [name, text] of Object.entries({
    "one line": `${HEAD}export default defineConfig({\n  plugins: [react()],\n})\n`,
    "a line each": `${HEAD}export default defineConfig({\n  plugins: [\n    react(),\n    other(),\n  ],\n})\n`,
    "an empty list": `${HEAD}export default defineConfig({ plugins: [] })\n`,
    "a plain object": `${HEAD}export default { server: { port: 1 }, plugins: [react()] }\n`,
    "lists of others":
      `/// <reference types="vitest/config" />\n${HEAD}// plugins: [old()]\nexport default defineConfig({\n` +
      '  worker: { plugins: [] }, // plugins: [\n  define: { a: "plugins: [" },\n' +
      '  plugins: [react({ babel: { plugins: ["babel-plugin-react-compiler"] } })],\n})\n',
    "windows and semicolons":
      `${HEAD.replaceAll('"', "'").replaceAll("\n", ";\n").replace("\n;", "\n")}export default defineConfig({ plugins: [react()] });\n`.replaceAll(
        "\n",
        "\r\n",
      ),
  }))
    test(`round trip: ${name}`, () => {
      const added = addVitePlugin(text)!
      expect(isViteReady(added)).toBe(true)
      expect(added.replaceAll("\r\n", "").includes("\n")).toBe(!text.includes("\r\n"))
      expect(removeVitePlugin(added)).toEqual({ text, state: "removed" })
    })
  test("the plugin goes into the list of the config itself", () => {
    const text = `${HEAD}export default defineConfig({\n  worker: { plugins: [] },\n  plugins: [react()],\n})\n`
    expect(addVitePlugin(text)).toContain(
      "worker: { plugins: [] },\n  plugins: [hotpaint(), react()]",
    )
    const lines = `${HEAD}export default defineConfig({\n  plugins: [\n    react(),\n  ],\n})\n`
    expect(addVitePlugin(lines)).toContain("plugins: [\n    hotpaint(),\n    react(),\n  ]")
  })
  const wrapped = {
    "a function":
      "export default defineConfig(({ mode }) => {\n  return { plugins: [react()] }\n})\n",
    "a function that is an object":
      "export default defineConfig(() => ({ plugins: [react()] }));\n",
    "a function without a helper": "export default ({ mode }) => {\n  return defineConfig({})\n}\n",
    "a list by name": "export default defineConfig({ plugins })\n",
    "no list": "export default defineConfig({ server: {} })",
    "two lists": "export default defineConfig({ plugins: [a()], plugins: [b()] })\n",
    "a promise": "export default Promise.resolve({ plugins: [react()] })\n",
    "an odd text":
      'export default defineConfig({ define: { a: `\n${"`"}\n`, b: /["\'`]/ } })\n\n// end\n',
    "code behind it": "export default mergeConfig(base, {})\n\nfunction later() {}\n",
    "an export in a text before it":
      "const stub = () => {\n  return 'export default null'\n}\nexport default defineConfig(() => ({}))\n",
    "a word in a comment": "// not module.exports\nexport default defineConfig(() => ({}))\n",
    "a name": "const config = { plugins: [react()] }\nexport default config\n",
    "a call with a name": "const config = () => ({})\nexport default defineConfig(config);\n",
  }
  for (const [name, body] of Object.entries(wrapped))
    for (const text of [HEAD + body, (HEAD + body).replaceAll("\n", "\r\n")])
      test(`wrapped: ${name}${text.includes("\r") ? ", windows" : ""}`, () => {
        const added = addVitePlugin(text)!
        expect(added).toContain("export default hotpaint.wrap(")
        expect(added.match(/^export default/gm)).toHaveLength(1)
        expect(/[^\r]\n/.test(added)).toBe(!text.includes("\r"))
        expect(isViteReady(added)).toBe(true)
        expect(removeVitePlugin(added)).toEqual({ text, state: "removed" })
      })
  test("unfamiliar configs are refused", () => {
    for (const body of [
      "export default function config() {}\n",
      "const config = {}\nexport { config as default }\n",
      "module.exports = {}\n",
      "const viteConfig = {}\nexport default defineConfig(({ mode }) => viteConfig)\n",
      "const text = `\nexport default {}\n`\nexport default defineConfig(() => ({}))\n",
    ])
      expect(addVitePlugin(HEAD + body), body).toBeNull()
  })
  test("a config whose name is used or typed keeps it, and stays exported", () => {
    const added = addVitePlugin(`${HEAD}export default defineConfig(() => ({}))\n`)!
    const used = removeVitePlugin(`${added}console.log(viteConfig)\n`)
    expect(used.state).toBe("removed")
    expect(used.text).toMatch(/^const viteConfig = .*\n\nexport default viteConfig\n/m)
    for (const start of ["const viteConfig: UserConfig =", "export const viteConfig ="]) {
      const text = `${HEAD}${start} { plugins: [react()] }\nexport default viteConfig\n`
      const own = addVitePlugin(text)!
      expect(own).toContain("export default hotpaint.wrap(viteConfig)")
      expect(removeVitePlugin(own)).toEqual({ text, state: "removed" })
    }
  })
  test("an import below the export stays whole", () => {
    const late = 'import react from "@vitejs/plugin-react"\n'
    for (const body of [
      "export default { plugins: [react()] }\n",
      "export default (() => ({}))()\n",
    ]) {
      const added = addVitePlugin(body + late)!
      expect(added).toContain(`import hotpaint from "hotpaint/vite"\n${late}`)
      expect(removeVitePlugin(added)).toEqual({ text: body + late, state: "removed" })
    }
  })
  test("the wrapper adds the plugin to every kind of config", async () => {
    const names = (config: unknown) =>
      (config as { plugins: unknown[] }).plugins
        .flat()
        .filter(Boolean)
        .map((plugin) => (plugin as { name: string }).name)
    const own = { base: "/a/", plugins: [{ name: "own" }] }
    expect(names(hotpaint.wrap(own))).toEqual(["hotpaint", "own"])
    expect(own.plugins).toHaveLength(1)
    expect(hotpaint.wrap(own).base).toBe("/a/")
    expect(names(hotpaint.wrap({}))).toEqual(["hotpaint"])
    expect(names(await hotpaint.wrap(Promise.resolve(own)))).toEqual(["hotpaint", "own"])
    const byMode = hotpaint.wrap(({ mode }: { mode: string }) => ({ plugins: [{ name: mode }] }))
    expect(names(byMode({ mode: "test" }))).toEqual(["hotpaint", "test"])
    expect(names(await hotpaint.wrap(async () => own)())).toEqual(["hotpaint", "own"])
  })
  test("an edited part is a conflict", () => {
    const added = addVitePlugin(`${HEAD}export default defineConfig({ plugins: [react()] })\n`)!
    expect(removeVitePlugin(added.replace("hotpaint()", "hotpaint({ a: 1 })")).state).toBe(
      "conflict",
    )
    expect(removeVitePlugin(HEAD).state).toBe("absent")
  })
})

test("the bridge ends with a server that never listened", async () => {
  const root = tempFolder("vite node")
  writeFileSync(join(root, "package.json"), "{}")
  const { VITEST } = process.env
  delete process.env.VITEST
  try {
    let closed = 0
    const server = {
      config: { root, base: "/" },
      httpServer: createServer(),
      middlewares: { use() {} },
      close: async () => {
        closed++
      },
    }
    await hotpaint().configureServer(server)
    const running = readDiscovery(root)!
    expect(await isLive(running)).toBe(true)
    await server.close()
    expect(closed).toBe(1)
    expect(readDiscovery(root)).toBeNull()
    expect(await isLive(running)).toBe(false)
  } finally {
    process.env.VITEST = VITEST
  }
})

describe("the pages that may connect", () => {
  const allowed = (server: { cors?: unknown; allowedHosts?: unknown }, ...origins: string[]) =>
    origins.filter(pagesOf({ server }))
  const local = ["http://localhost:8000", "http://127.0.0.1:3000", "https://shop.localhost"]
  const others = ["https://shop.test", "https://localhost.evil.example", "null", ""]

  test("the ones on this computer, whatever else is set", () => {
    expect(allowed({}, ...local, ...others)).toEqual(local)
    // This lets any website load the scripts, and says nothing about which page is the app.
    expect(allowed({ cors: true, allowedHosts: true }, ...local, ...others)).toEqual(local)
    expect(allowed({ cors: { origin: "*" } }, ...others)).toEqual([])
  })
  test("the ones that the config names", () => {
    const cors = { origin: ["https://shop.test", /^https:\/\/.+\.example$/] }
    expect(allowed({ cors }, ...others)).toEqual(others.slice(0, 2))
    const hosts = { cors: true, allowedHosts: ["shop.test", ".outline.dev"] }
    const named = ["https://shop.test", "https://local.outline.dev:3000", "http://outline.dev"]
    expect(allowed(hosts, ...named, "https://notoutline.dev", "https://a.shop.test")).toEqual(named)
  })
})

test("folders to watch can be added by hand, and go with the plugin", () => {
  const watched = '{ watch: ["../templates"] }'
  const first = 'import { defineConfig } from "vite"\n'
  const long = "export default defineConfig(() => {\n  return {}\n})\n"
  for (const rest of ["export default { plugins: [] }\n", "export default config\n", long]) {
    const added = addVitePlugin(first + rest)!
    const edited = added
      .replace("hotpaint()", `hotpaint(${watched})`)
      .replace(/wrap\((\w+)\)/, `wrap($1, ${watched})`)
    expect(edited).toContain(watched)
    expect(isViteReady(edited)).toBe(true)
    expect(removeVitePlugin(edited)).toEqual({ text: first + rest, state: "removed" })
  }
})
