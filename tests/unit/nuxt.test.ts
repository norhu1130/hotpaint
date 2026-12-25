import { describe, expect, test } from "vitest"
import { addNuxtModule, isNuxtReady, removeNuxtModule } from "../../src/cli/nuxt"

describe("the config of Nuxt", () => {
  for (const [name, text] of Object.entries({
    "no modules": 'export default defineNuxtConfig({\n  ssr: true,\n  css: ["a.css"],\n})\n',
    "one line": "export default defineNuxtConfig({ devtools: { enabled: true } })\n",
    "nothing at all": "export default defineNuxtConfig({})\n",
    "a list on one line": "export default defineNuxtConfig({\n  modules: ['@nuxt/ui'],\n})\n",
    "a line each":
      'export default defineNuxtConfig({\n  modules: [\n    "@nuxt/ui",\n    "@nuxt/image",\n  ],\n})\n',
    "a plain object": "export default {\n  modules: ['a'],\n}\n",
    windows: "export default defineNuxtConfig({\r\n  ssr: true,\r\n})\r\n",
    "modules of something else":
      'export default defineNuxtConfig({\n  // modules: [\n  nitro: { modules: ["x"] },\n})\n',
  }))
    test(`round trip: ${name}`, () => {
      const added = addNuxtModule(text)!
      expect(isNuxtReady(added)).toBe(true)
      expect(added.replaceAll("\r\n", "").includes("\n")).toBe(!text.includes("\r\n"))
      expect(removeNuxtModule(added)).toEqual({ text, state: "removed" })
    })

  test("the module comes first in the list, in the style of the file", () => {
    expect(addNuxtModule("export default defineNuxtConfig({\n  modules: ['a'],\n})\n")).toBe(
      "export default defineNuxtConfig({\n  modules: ['hotpaint/nuxt', 'a'],\n})\n",
    )
    expect(addNuxtModule('export default defineNuxtConfig({\n  a: "",\n})\n')).toBe(
      'export default defineNuxtConfig({\n  modules: ["hotpaint/nuxt"],\n  a: "",\n})\n',
    )
  })

  test("an empty list looks like one of our own afterwards and goes as a whole", () => {
    const added = addNuxtModule("export default defineNuxtConfig({ modules: [] })\n")!
    expect(added).toContain("modules: ['hotpaint/nuxt']")
    expect(removeNuxtModule(added).text).toBe("export default defineNuxtConfig({ })\n")
  })

  test("unfamiliar configs are refused", () => {
    for (const text of [
      "export default defineNuxtConfig({ modules })\n",
      "export default defineNuxtConfig({ modules: list })\n",
      "const config = {}\nexport default config\n",
      "export default defineNuxtConfig(() => ({}))\n",
      "export default defineNuxtConfig({ modules: ['a'], modules: ['b'] })\n",
    ])
      expect(addNuxtModule(text), text).toBeNull()
  })

  test("an edited part is a conflict", () => {
    const text = 'export default defineNuxtConfig({ modules: [["hotpaint/nuxt/x", {}]] })\n'
    expect(removeNuxtModule(text).state).toBe("conflict")
    expect(removeNuxtModule("export default {}\n").state).toBe("absent")
  })
})
