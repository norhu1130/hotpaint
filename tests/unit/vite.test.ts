import { describe, expect, test } from "vitest"
import { addVitePlugin, isViteReady, removeVitePlugin } from "../../src/cli/vite"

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
  test("unfamiliar configs are refused", () => {
    for (const body of [
      "export default defineConfig(({ mode }) => ({ plugins: [react()] }))\n",
      "export default defineConfig({ plugins })\n",
      "export default defineConfig({ server: {} })\n",
      "export default defineConfig({ plugins: [a()], plugins: [b()] })\n",
      "const config = { plugins: [react()] }\nexport default config\n",
    ])
      expect(addVitePlugin(HEAD + body), body).toBeNull()
  })
  test("an edited part is a conflict", () => {
    const added = addVitePlugin(`${HEAD}export default defineConfig({ plugins: [react()] })\n`)!
    expect(removeVitePlugin(added.replace("hotpaint()", "hotpaint({ a: 1 })")).state).toBe(
      "conflict",
    )
    expect(removeVitePlugin(HEAD).state).toBe("absent")
  })
})
