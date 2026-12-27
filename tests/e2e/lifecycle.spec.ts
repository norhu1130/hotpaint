import { createHash } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:net"
import { join, relative } from "node:path"
import { expect } from "@playwright/test"
import { discoveryPath, readDiscovery } from "../../src/server/discovery"
import { test } from "./base"
import { copyApp, hotpaintDev, mustRun, CLEAN, run, serve, TARBALL, WORK } from "./consumer"

test.setTimeout(180_000)

let dir: string
test.beforeEach(({}, info) => {
  dir = join(WORK, `lifecycle ${info.testId.slice(-8)}`)
  copyApp(CLEAN, dir)
})
test.afterEach(() => rmSync(dir, { recursive: true, force: true }))

const path = (file: string) => join(dir, file)
const read = (file: string) => readFileSync(path(file), "utf8")
const init = (...args: string[]) =>
  run(dir, "npm", [
    "exec",
    "--yes",
    "--package",
    TARBALL,
    "--",
    "hotpaint",
    "init",
    "--from",
    TARBALL,
    ...args,
  ])
const HOOK_FILES = [
  ".claude/settings.local.json",
  ".codex/hooks.json",
  ".cursor/hooks.json",
  ".gemini/settings.json",
  ".agents/hooks.json",
  ".github/hooks/hotpaint.json",
  ".devin/hooks.v1.json",
  ".opencode/plugins/hotpaint.js",
]
const remove = () => run(dir, "npm", ["exec", "--", "hotpaint", "remove"])

/** Hash of every project file except dependencies, build output and what `next dev` generates. */
function state(): Record<string, string> {
  const files: Record<string, string> = {}
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const file = relative(dir, join(entry.parentPath, entry.name))
    if (!entry.isFile() || /^((node_modules|\.next)\/|(AGENTS|CLAUDE)\.md$|next-env)/.test(file))
      continue
    files[file] = createHash("sha256")
      .update(readFileSync(path(file)))
      .digest("hex")
  }
  return files
}

function addUserConfig() {
  mkdirSync(path(".claude"))
  writeFileSync(
    path(".claude/settings.local.json"),
    '{\n  "permissions": { "allow": ["Bash(ls)"] },\n  "hooks": {\n    "PreToolUse": [\n      { "matcher": "Bash", "hooks": [{ "type": "command", "command": "true" }] }\n    ]\n  }\n}\n',
  )
  writeFileSync(path("instrumentation-client.ts"), 'performance.mark("app-start")\n')
}

test("G2 setup is repeatable and removal restores a clean project", () => {
  const before = state()
  const dry = init("--dry-run").output
  expect(dry).toContain("Nothing was changed")
  expect(dry).toContain("changes package.json and package-lock.json")
  expect(dry).toContain("+ .claude/settings.local.json")
  expect(dry).toContain("create .hotpaint")
  expect(dry).not.toContain("hotpaint/hook")
  expect(init("--dry-run", "--verbose").output).toContain("hotpaint/hook")
  expect(state()).toEqual(before)
  // Agents can be added later.
  expect(init("--agents", "claude").status).toBe(0)
  expect(existsSync(path(".codex"))).toBe(false)
  expect(init("--agents", "all").status).toBe(0)
  const after = state()
  for (const file of HOOK_FILES) expect(after[file], file).toBeTruthy()
  const again = init("--agents", "all")
  expect(again.output).toContain("already set up")
  expect(state()).toEqual(after)
  expect(remove()).toMatchObject({ status: 0 })
  expect(state()).toEqual(before)
  expect(existsSync(path("node_modules/hotpaint"))).toBe(false)
  for (const folder of [".hotpaint", ...HOOK_FILES.map((file) => file.split("/")[0]!)])
    expect(existsSync(path(folder)), folder).toBe(false)
})

test("G2 existing hooks, instrumentation and later work survive", () => {
  addUserConfig()
  const before = state()
  expect(init().status).toBe(0)
  expect(read("instrumentation-client.ts")).toMatch(/^performance\.mark/)
  expect(JSON.parse(read(".claude/settings.local.json")).hooks.PreToolUse).toHaveLength(2)
  writeFileSync(path("app/New.tsx"), "export const New = () => null\n")
  expect(remove().status).toBe(0)
  const { "app/New.tsx": added, ...rest } = state()
  expect(added).toBeTruthy()
  expect(rest["package.json"]).toBe(before["package.json"])
  expect(rest["package-lock.json"]).toBe(before["package-lock.json"])
  expect(rest["instrumentation-client.ts"]).toBe(before["instrumentation-client.ts"])
  const settings = JSON.parse(read(".claude/settings.local.json"))
  expect(settings.permissions).toEqual({ allow: ["Bash(ls)"] })
  expect(Object.keys(settings.hooks)).toEqual(["PreToolUse"])
  expect(settings.hooks.PreToolUse).toHaveLength(1)
})

test("G2 another clone can be cleaned, checks its types without the package, and is told", async () => {
  mustRun(dir, "npm", ["exec", "--package", TARBALL, "--", "hotpaint", "init", "--from", TARBALL])
  // What is not in version control is missing there.
  rmSync(path(".hotpaint"), { recursive: true })
  rmSync(path(".claude"), { recursive: true, force: true })
  for (const folder of [
    ".codex",
    ".cursor",
    ".gemini",
    ".agents",
    ".github",
    ".devin",
    ".opencode",
  ])
    rmSync(path(folder), { recursive: true, force: true })
  const server = await serve(dir, "npm", ["run", "dev"])
  await server.stop()
  expect(server.output()).toContain("No agent is connected in this folder")

  const installed = path("node_modules/hotpaint")
  renameSync(installed, `${installed}.away`)
  const types = run(dir, "npx", ["tsc", "--noEmit", "--skipLibCheck"])
  renameSync(`${installed}.away`, installed)
  expect(types.output).not.toContain("hotpaint")

  const result = remove()
  expect(result.status, result.output).toBe(0)
  expect(result.output).toContain("npm uninstall hotpaint")
  expect(JSON.parse(read("package.json")).scripts.dev).toBe("next dev")
  expect(existsSync(path("instrumentation-client.ts"))).toBe(false)
  expect(remove().output).toContain("No Hotpaint setup found")
})

test("G2 fragments the user edited are kept and reported", () => {
  expect(init().status).toBe(0)
  const edited = read("instrumentation-client.ts").replace("void import", "await import")
  writeFileSync(path("instrumentation-client.ts"), edited)
  writeFileSync(
    path("package.json"),
    read("package.json").replace("-- next dev", "-- next dev -p 4000"),
  )
  const result = remove()
  expect(result.status).toBe(1)
  expect(result.output).toContain("instrumentation-client.ts")
  expect(result.output).toContain("dev script")
  expect(read("instrumentation-client.ts")).toBe(edited)
  expect(read("package.json")).toContain("next dev -p 4000")
  // The kept fragments still need the package.
  expect(existsSync(path("node_modules/hotpaint/dist/cli.cjs"))).toBe(true)
  rmSync(path("instrumentation-client.ts"))
  writeFileSync(path("package.json"), read("package.json").replace("hotpaint dev -- ", ""))
  expect(remove().status).toBe(0)
  expect(existsSync(path("node_modules/hotpaint"))).toBe(false)
})

test("G2 files of other agents that cannot be merged are left alone", () => {
  mkdirSync(path(".codex"))
  mkdirSync(path(".github/workflows"), { recursive: true })
  writeFileSync(path(".github/workflows/ci.yml"), "on: push\n")
  writeFileSync(path(".codex/hooks.json"), '{ // mine\n  "hooks": {} }\n')
  const before = state()
  const result = init("--agents", "codex,copilot,cursor")
  expect(result.status).toBe(0)
  expect(result.output).toContain("Codex edits stay unnamed")
  expect(state()[".codex/hooks.json"]).toBe(before[".codex/hooks.json"])
  expect(existsSync(path(".claude"))).toBe(false)
  expect(remove().status).toBe(0)
  expect(state()).toEqual(before)
  expect(init("--agents", "emacs").output).toContain("Unknown agent: emacs")
  expect(state()).toEqual(before)
})

test("G2 unsupported projects are refused before any write", () => {
  const original = read("package.json")
  for (const script of ["next dev & next dev -p 1", "cd web && next dev", "concurrently next"]) {
    writeFileSync(path("package.json"), original.replace('"next dev"', JSON.stringify(script)))
    const before = state()
    const result = init()
    expect(result.status).toBe(1)
    expect(result.output).toContain("To set up by hand")
    expect(state()).toEqual(before)
  }
  writeFileSync(path("package.json"), original)
  writeFileSync(path("pnpm-lock.yaml"), "")
  const before = state()
  expect(init().status).toBe(1)
  expect(state()).toEqual(before)
})

test("G2 a failed install or write rolls everything back", () => {
  const before = state()
  const missing = run(dir, "npm", [
    "exec",
    "--yes",
    "--package",
    TARBALL,
    "--",
    "hotpaint",
    "init",
    "--from",
    join(WORK, "missing.tgz"),
  ])
  expect(missing.status).toBe(1)
  expect(missing.output).toContain("rolled back")
  expect(state()).toEqual(before)
  mkdirSync(path(".claude"))
  chmodSync(path(".claude"), 0o555)
  const blocked = init()
  chmodSync(path(".claude"), 0o755)
  expect(blocked.status).toBe(1)
  expect(blocked.output).toContain("rolled back")
  expect(state()).toEqual(before)
  expect(existsSync(path("node_modules/hotpaint"))).toBe(false)
})

test("G2 a dependency the user installed is not uninstalled", () => {
  mustRun(dir, "npm", ["install", "-D", TARBALL])
  const before = state()
  expect(run(dir, "npm", ["exec", "--", "hotpaint", "init"]).status).toBe(0)
  expect(remove().status).toBe(0)
  expect(state()).toEqual(before)
  expect(existsSync(path("node_modules/hotpaint/dist/cli.cjs"))).toBe(true)
})

test("G2 npm run dev forwards flags, follows port fallback and shuts down cleanly", async ({
  page,
}) => {
  expect(init().status).toBe(0)
  const blocker = createServer()
    .listen(3000)
    .on("error", () => {})
  const server = await serve(dir, "npm", ["run", "dev"])
  try {
    expect(new URL(server.url).port).not.toBe("3000")
    await page.goto(server.url)
    await expect(page.locator("hotpaint-overlay .chip")).toHaveText("Hotpaint · Connected")
    const refused = await hotpaintDev(dir).then(
      () => "",
      (error: Error) => error.message,
    )
    expect(refused).toContain("already running")
    expect(remove().output).toContain("Stop it first")
  } finally {
    blocker.close()
    const discovery = readDiscovery(dir)!
    process.kill(discovery.pid, "SIGINT")
    await server.exited
  }
  expect(existsSync(discoveryPath(dir))).toBe(false)
  await expect(fetch(server.url)).rejects.toThrow()

  // A crash leaves a stale discovery file. The next start must recover.
  const crashed = await hotpaintDev(dir)
  const child = Number(run(dir, "pgrep", ["-P", String(crashed.child.pid)]).output.trim())
  crashed.child.kill("SIGKILL")
  process.kill(child, "SIGTERM")
  await crashed.exited
  expect(existsSync(discoveryPath(dir))).toBe(true)
  const recovered = await hotpaintDev(dir)
  expect(await recovered.stop("SIGTERM")).not.toBeNull()
  expect(existsSync(discoveryPath(dir))).toBe(false)
})

test("G2 a dev script that does more than start Next.js", async ({ page }) => {
  const original = read("package.json")
  const own = `node -e 0 && NODE_OPTIONS='--no-warnings' next dev | cat`
  writeFileSync(path("package.json"), original.replace('"next dev"', JSON.stringify(own)))
  expect(init().status).toBe(0)
  expect(JSON.parse(read("package.json")).scripts.dev).toBe(
    "node -e 0 && NODE_OPTIONS='--no-warnings' hotpaint dev -- next dev | cat",
  )
  const server = await serve(dir, "npm", ["run", "dev"])
  try {
    await page.goto(server.url)
    await expect(page.locator("hotpaint-overlay .chip")).toHaveText("Hotpaint · Connected")
  } finally {
    await server.stop()
  }
  await expect.poll(() => existsSync(discoveryPath(dir))).toBe(false)
  // Also without the record of what was changed, as in another clone.
  rmSync(path(".hotpaint"), { recursive: true, force: true })
  expect(remove().status).toBe(0)
  expect(JSON.parse(read("package.json")).scripts.dev).toBe(own)
})

test("G2 a JavaScript project with src/app is supported", async ({ page }) => {
  mkdirSync(path("src"))
  renameSync(path("app"), path("src/app"))
  for (const file of readdirSync(path("src/app"), { recursive: true, encoding: "utf8" }))
    if (file !== "page.tsx" && file !== "layout.tsx")
      rmSync(path(`src/app/${file}`), { recursive: true, force: true })
  rmSync(path("src/app/page.tsx"))
  rmSync(path("src/app/layout.tsx"))
  rmSync(path("tsconfig.json"))
  rmSync(path("next.config.ts"))
  writeFileSync(
    path("next.config.mjs"),
    "export default { turbopack: { root: import.meta.dirname } }\n",
  )
  writeFileSync(
    path("src/app/layout.jsx"),
    "export default function Layout({ children }) {\n  return <html><body>{children}</body></html>\n}\n",
  )
  writeFileSync(
    path("src/app/page.jsx"),
    "export default function Page() {\n  return <h1>Plain JavaScript</h1>\n}\n",
  )
  const before = state()
  expect(init().status).toBe(0)
  expect(existsSync(path("src/instrumentation-client.js"))).toBe(true)
  const server = await hotpaintDev(dir)
  try {
    await page.goto(server.url)
    await expect(page.locator("hotpaint-overlay .chip")).toHaveText("Hotpaint · Connected")
  } finally {
    await server.stop()
  }
  expect(remove().status).toBe(0)
  expect(state()).toEqual(before)
})

test("G3 production contains no trace of Hotpaint, before and after removal", async ({ page }) => {
  expect(init().status).toBe(0)
  const check = async () => {
    mustRun(dir, "npm", ["run", "build"])
    const traces = run(dir, "grep", [
      "-rliE",
      "hotpaint-overlay|hotpaint:motion|HOTPAINT_PORT",
      ".next/static",
      ".next/server",
    ])
    expect(traces.output).toBe("")
    const server = await serve(dir, process.execPath, [
      "node_modules/next/dist/bin/next",
      "start",
      "-p",
      "0",
    ])
    const sockets: string[] = []
    const requests: string[] = []
    page.on("websocket", (socket) => sockets.push(socket.url()))
    page.on("request", (request) => requests.push(request.url()))
    try {
      await page.goto(server.url)
      await page.locator("button", { hasText: "Get started" }).click()
      await expect(page.locator("output")).toHaveText("1")
      // Long enough for the overlay to appear, if anything of it were left.
      await page.waitForTimeout(1500)
      await expect(page.locator("hotpaint-overlay")).toHaveCount(0)
      expect(sockets).toEqual([])
      for (const url of requests) expect(new URL(url).origin).toBe(new URL(server.url).origin)
    } finally {
      await server.stop("SIGTERM")
    }
  }
  await check()
  expect(remove().status).toBe(0)
  await check()
})

test("G2 init at a terminal asks which agents to connect and before any change", () => {
  mustRun(dir, "npm", ["install", "-D", TARBALL])
  const before = state()
  // A home folder with traces of Codex only, so that the suggestion is known.
  const home = path("node_modules/.home")
  mkdirSync(join(home, ".codex"), { recursive: true })
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, TERM: "xterm-256color" }
  delete env.CI
  const type = (steps: [wait: string, keys: string][], size = [40, 100]) =>
    run(
      dir,
      "/usr/bin/env",
      [
        "python3",
        join(import.meta.dirname, "terminal.py"),
        JSON.stringify({ size, steps }),
        // Not `node`: a version manager finds its versions through the home folder.
        process.execPath,
        "node_modules/hotpaint/dist/cli.cjs",
        "init",
      ],
      env,
    )
  const [ENTER, DOWN, CANCEL] = ["\r", "\x1b[B", "\x03"]
  const agents = "Which agents do you use here?"
  const apply = "Make these changes"

  const cancelled = type([[agents, CANCEL]])
  expect(cancelled.status, cancelled.output).toBe(1)
  expect(cancelled.output).toContain("Nothing was changed")
  const declined = type([
    [agents, ENTER],
    [apply, "n"],
  ])
  expect(declined.status, declined.output).toBe(1)
  expect(state()).toEqual(before)

  // Claude and Codex are ticked. One down from Claude is Codex: untick it.
  const chosen = type([
    [agents, DOWN],
    ["Codex", " "],
    ["Codex", ENTER],
    [apply, ENTER],
  ])
  expect(chosen.status, chosen.output).toBe(0)
  expect(chosen.output).toContain("+ .claude/settings.local.json")
  expect(chosen.output).toMatch(/Connected agents: Claude\r?\n/)
  expect(existsSync(path(".codex"))).toBe(false)

  // The second time only the others are offered, and none is ticked.
  const again = type([[agents, ENTER]])
  expect(again.status, again.output).toBe(0)
  expect(again.output).toContain("Already connected: Claude")
  expect(again.output).toContain("already set up")
  expect(remove().status).toBe(0)
  expect(state()).toEqual(before)

  // A terminal without a size cannot show a question. It is treated like none.
  const unsized = type([], [0, 0])
  expect(unsized.status, unsized.output).toBe(0)
  expect(unsized.output).not.toContain(agents)
  expect(unsized.output).toContain("Connected agents: Claude, Codex")
})

test("G2 doctor finds what is broken and changes nothing", () => {
  const doctor = () => run(dir, "npm", ["exec", "--package", TARBALL, "--", "hotpaint", "doctor"])
  const bare = doctor()
  expect(bare.status).toBe(1)
  expect(bare.output).toContain("hotpaint is not installed")
  expect(init("--agents", "claude,codex").status).toBe(0)
  expect(doctor()).toMatchObject({ status: 0 })
  writeFileSync(path(".codex/hooks.json"), "{}\n")
  writeFileSync(path("instrumentation-client.ts"), "")
  writeFileSync(
    path(".claude/settings.local.json"),
    read(".claude/settings.local.json").replace("{", '{ "disableAllHooks": true,'),
  )
  const before = state()
  const { status, output } = doctor()
  expect(status).toBe(1)
  expect(output).toContain("The page does not load Hotpaint")
  expect(output).toContain("Codex: hooks are gone")
  expect(output).toContain("disableAllHooks")
  expect(output).toContain("3 things to fix")
  expect(state()).toEqual(before)
})

test("G2 help is there after a command too, and changes nothing", () => {
  const before = state()
  for (const args of [["--help"], ["init", "--help"], ["review", "-h"], ["run", "--help"]]) {
    const { status, output } = run(dir, "npm", [
      "exec",
      "--package",
      TARBALL,
      "--",
      "hotpaint",
      ...args,
    ])
    expect(status, output).toBe(0)
    expect(output).toContain("hotpaint init [--yes]")
  }
  expect(state()).toEqual(before)
})
