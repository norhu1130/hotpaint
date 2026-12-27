import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "vitest"
import { targetsAbove } from "../../src/cli/above"
import { CLAUDE, TARGETS } from "../../src/cli/agents"
import { hookFile, hookState, missingHookKeys } from "../../src/cli/managed"
import { readManifest, writeManifest } from "../../src/cli/manifest"
import { remove } from "../../src/cli/remove"
import { deliver, findApps } from "../../src/hooks/deliver"
import plugin from "../../src/hooks/opencode"
import {
  discoveryPath,
  readDiscovery,
  removeDiscovery,
  writeDiscovery,
} from "../../src/server/discovery"
import { tempFolder } from "./folder"

/** A repository with two apps, and one of another repository inside of it. */
function repository() {
  const top = realpathSync.native(tempFolder("above"))
  const [web, docs, other] = ["apps/web", "apps/docs", "vendor/other"].map((app) => join(top, app))
  for (const folder of [web!, docs!, other!]) {
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, "package.json"), "{}")
  }
  mkdirSync(join(top, ".git"))
  mkdirSync(join(other!, ".git"))
  return { top, web: web!, docs: docs!, other: other! }
}

const above = (app: string, id: string) => targetsAbove(app).find((entry) => entry.id === id)!

describe("hooks at the top of a repository", () => {
  for (const { id, file } of TARGETS)
    test(`${id}: two apps share them, and each takes back its part`, () => {
      const { web, docs } = repository()
      const path = join(web, above(web, id).target.file)
      expect(path.endsWith(file)).toBe(true)
      mkdirSync(join(path, ".."), { recursive: true })

      const one = hookFile(above(web, id).target, null)!
      writeFileSync(path, one)
      expect(hookState(above(web, id).target, one)).toBe("ready")
      expect(hookState(above(docs, id).target, one)).toBe("outdated")
      const both = hookFile(above(docs, id).target, one)!
      writeFileSync(path, both)
      expect(both).toContain("'apps/docs','apps/web'")
      // Not a second entry next to the first.
      expect(both.split("apps/web").length).toBe(one.split("apps/web").length)
      expect(hookState(above(web, id).target, both)).toBe("ready")
      expect(hookFile(above(docs, id).without!, both)).toBe(one)
      writeFileSync(path, one)
      expect(above(web, id).without).toBeNull()
    })

  test("without a record, an app takes back only what looks into it", async () => {
    const { top, web, docs } = repository()
    const file = join(top, CLAUDE.file)
    mkdirSync(join(top, ".claude"))
    const text = hookFile(above(web, "claude").target, null)!
    writeFileSync(file, text)
    await remove(docs)
    expect(existsSync(file)).toBe(true)
    await remove(web)
    expect(existsSync(join(top, ".claude"))).toBe(false)
  })

  /** Puts the hooks of an app at the top and records it, as `init` does. */
  const share = (app: string, id: string) => {
    const { target } = above(app, id)
    const path = join(app, target.file)
    const text = existsSync(path) ? readFileSync(path, "utf8") : null
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, hookFile(target, text)!)
    const createdKeys = target.kind === "entries" ? missingHookKeys(text ?? "", target) : []
    const folders = text === null ? [join(target.file, "..")] : []
    const known = readManifest(app)
    const record = { created: text === null, folders, createdKeys }
    writeManifest(app, { v: 1, ...known, above: { ...known?.above, [id]: record } })
    return path
  }

  for (const id of ["claude", "copilot", "opencode"])
    test(`${id}: nothing is left when the app that began goes first`, async () => {
      const { web, docs } = repository()
      const path = share(web, id)
      share(docs, id)
      expect(await remove(web)).toBe(true)
      expect(hookState(above(docs, id).target, readFileSync(path, "utf8"))).toBe("ready")
      expect(await remove(docs)).toBe(true)
      expect(existsSync(path)).toBe(false)
      expect(existsSync(join(path, ".."))).toBe(false)
      // An earlier version left empty files behind.
      const { target } = above(web, id)
      expect(hookFile(target, "")).toBe(hookFile(target, null))
    })

  test("an app leaves the hooks of the others alone when one was edited", async () => {
    const { web, docs } = repository()
    const path = share(web, "claude")
    share(docs, "claude")
    const settings = JSON.parse(readFileSync(path, "utf8"))
    settings.hooks.Stop[0].hooks[0].command += " --mine"
    const edited = JSON.stringify(settings, null, 2)
    writeFileSync(path, edited)
    expect(await remove(web)).toBe(false)
    expect(readFileSync(path, "utf8")).toBe(edited)
    // The user did it by hand.
    writeFileSync(path, edited.replaceAll("'apps/docs','apps/web'", "'apps/docs'"))
    expect(await remove(web)).toBe(true)
    expect(readFileSync(path, "utf8")).toContain("apps/docs")
  })

  for (const id of ["claude", "opencode"])
    test(`${id}: the top is not set up by an app below, and can be`, async () => {
      const { top, web } = repository()
      writeFileSync(join(top, "package.json"), "{}")
      const path = share(web, id)
      const text = readFileSync(path, "utf8")
      await remove(top)
      expect(readFileSync(path, "utf8")).toBe(text)
      const plain = TARGETS.find((target) => target.id === id)!
      expect(hookFile(plain, text)).toBe(hookFile(plain, null))
    })

  for (const id of ["claude", "opencode"])
    test(`${id}: the app at the top leaves its hooks to the ones below`, async () => {
      const { top, web } = repository()
      writeFileSync(join(top, "package.json"), "{}")
      const plain = TARGETS.find((target) => target.id === id)!
      const path = join(top, plain.file)
      mkdirSync(join(path, ".."), { recursive: true })
      writeFileSync(path, hookFile(plain, null)!)
      const createdKeys = plain.kind === "entries" ? missingHookKeys("", plain) : []
      const record = { created: true, folders: [join(plain.file, "..")], createdKeys }
      writeManifest(top, { v: 1, agents: { [id]: record } })
      // As `init` in it leaves it: the hooks at the top were enough.
      const none = { created: false, folders: [], createdKeys: [] }
      writeManifest(web, { v: 1, agents: { [id]: none } })
      expect(await remove(top)).toBe(true)
      expect(hookState(above(web, id).target, readFileSync(path, "utf8"))).toBe("ready")
      expect(await remove(web)).toBe(true)
      expect(existsSync(path)).toBe(false)
    })

  test("the hooks of an app at the top are enough for the ones below", () => {
    const { top, web } = repository()
    mkdirSync(join(top, ".claude"))
    const list = hookFile(above(web, "claude").target, null)
    const plain = hookFile(CLAUDE, list)!
    expect(plain).toBe(hookFile(CLAUDE, null))
    writeFileSync(join(top, CLAUDE.file), plain)
    expect(hookFile(above(web, "claude").target, plain)).toBe(plain)
  })

  test("none in the home folder, for an app at the top, or with a name for a shell", () => {
    const { top, web } = repository()
    expect(targetsAbove(web, top)).toEqual([])
    expect(targetsAbove(top)).toEqual([])
    const odd = join(top, "apps/$(web)")
    mkdirSync(odd)
    expect(targetsAbove(odd)).toEqual([])
  })

  test("the command finds the package in an app and says nothing without it", () => {
    const { top, web, docs } = repository()
    const one = hookFile(above(docs, "claude").target, null)!
    mkdirSync(join(top, ".claude"))
    writeFileSync(join(top, CLAUDE.file), one)
    const { target } = above(web, "claude")
    const settings = JSON.parse(hookFile(target, one)!)
    const start = () =>
      spawnSync("sh", ["-c", settings.hooks.PreToolUse[0].hooks[0].command], {
        cwd: "/",
        env: { ...process.env, CLAUDE_PROJECT_DIR: top },
        encoding: "utf8",
      })
    expect(start()).toMatchObject({ status: 0, stdout: "", stderr: "" })
    const installed = join(web, "node_modules/hotpaint")
    mkdirSync(installed, { recursive: true })
    writeFileSync(join(installed, "package.json"), '{ "exports": { "./hook": "./hook.cjs" } }')
    writeFileSync(join(installed, "hook.cjs"), "console.log(process.argv[1])")
    expect(start()).toMatchObject({ status: 0, stdout: "claude\n", stderr: "" })
  })

  test("the plugin for OpenCode finds the package in an app and is harmless without it", async () => {
    const { top, web, docs } = repository()
    const { target } = above(web, "opencode")
    const file = join(web, target.file)
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(file, hookFile(above(docs, "opencode").target, null)!)
    writeFileSync(file, hookFile(above(web, "opencode").target, readFileSync(file, "utf8"))!)
    const load = () => {
      const code = `import(${JSON.stringify(file)}).then((m) => console.log(m.default.from ?? m.default.id))`
      return spawnSync("node", ["-e", code], { cwd: "/", encoding: "utf8" }).stdout.trim()
    }
    expect(load()).toBe("hotpaint")
    const installed = join(top, "apps/web/node_modules/hotpaint")
    mkdirSync(installed, { recursive: true })
    writeFileSync(join(installed, "package.json"), '{ "exports": { "./opencode": "./o.cjs" } }')
    writeFileSync(join(installed, "o.cjs"), 'module.exports = { from: "web" }')
    expect(load()).toBe("web")
  })
})

describe("the apps an agent can be working on", () => {
  const running: string[] = []
  const run = (root: string) => {
    writeDiscovery(root, { v: 1, run: root, port: 1, token: "t", pid: 1 })
    running.push(root)
  }
  afterEach(() =>
    running.splice(0).forEach((root) => existsSync(root) && removeDiscovery(root, root)),
  )
  const found = (...folders: string[]) => findApps(folders).map(({ root }) => root)

  test("from the top all of the repository, from an app only that one", () => {
    const { top, web, docs, other } = repository()
    for (const root of [web, docs, other]) run(root)
    expect(found(top).toSorted()).toEqual([docs, web])
    expect(found(join(top, "apps")).toSorted()).toEqual([docs, web])
    expect(found(web, top)).toEqual([web])
    mkdirSync(join(web, "src"))
    expect(found(join(web, "src"))).toEqual([web])
    expect(found(join(top, ".."))).toEqual([])
    // Killed, and its folder is gone.
    const record = discoveryPath(docs)
    rmSync(docs, { recursive: true })
    expect(found(top)).toEqual([web])
    rmSync(record)
  })

  test("an app at the top is found together with the ones below", () => {
    const { top, web } = repository()
    run(top)
    run(web)
    expect(found(top)).toEqual([top, web])
  })

  test("an app that ended without a word does not hold up the hook", async () => {
    const { web } = repository()
    const server = createServer().listen(0, "127.0.0.1")
    await new Promise((resolve) => server.once("listening", resolve))
    const { port } = server.address() as AddressInfo
    await new Promise((resolve) => server.close(resolve))
    run(web)
    const began = performance.now()
    await deliver({ ...readDiscovery(web)!, port }, {} as never)
    expect(performance.now() - began).toBeLessThan(300)
  })
})

test("OpenCode waits for all apps at once, and not for one after another", async () => {
  const { top, web, docs } = repository()
  const server = createServer(() => {})
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  const { port } = server.address() as AddressInfo
  for (const [i, app] of [web, docs].entries())
    writeDiscovery(app, { v: 1, run: `run-${i}`, port, token: "t", pid: process.pid })
  const hooks = await plugin.server({ directory: top })
  const started = performance.now()
  await hooks["tool.execute.before"]({ tool: "edit", sessionID: "s", callID: "c" }, { args: {} })
  const waited = performance.now() - started
  server.closeAllConnections()
  server.close()
  for (const app of [web, docs]) removeDiscovery(app, readDiscovery(app)!.run)
  expect(waited).toBeGreaterThan(1000)
  expect(waited).toBeLessThan(2000)
})
