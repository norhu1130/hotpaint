import { spawnSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join } from "node:path"
import { expect } from "@playwright/test"
import { test } from "./base"
import { PLAYGROUND, run, serve, TARBALL, WORK } from "./consumer"

test.setTimeout(240_000)

type Case = {
  name: string
  /** Where the package manager comes from, so that nothing has to be installed on the machine. */
  source: string
  command: string
  lock: string
  /** Files at the root of the workspace. The app is in `apps/web` then. */
  workspace?: Record<string, string>
  files?: Record<string, string>
}
const WORKSPACE = { name: "shop", private: true, workspaces: ["apps/*", "packages/*"] }
const CASES: Case[] = [
  { name: "pnpm", source: "pnpm@10", command: "pnpm", lock: "pnpm-lock.yaml" },
  { name: "Yarn 1", source: "yarn@1", command: "yarn", lock: "yarn.lock" },
  {
    name: "Yarn 4",
    source: "@yarnpkg/cli-dist@4",
    command: "yarn",
    lock: "yarn.lock",
    files: {
      // On a build server, Yarn refuses to write a lockfile unless told otherwise.
      ".yarnrc.yml":
        "nodeLinker: node-modules\nenableTelemetry: false\nenableImmutableInstalls: false\n",
      "yarn.lock": "",
    },
  },
  { name: "Bun", source: "bun@1", command: "bun", lock: "bun.lock" },
  {
    name: "a pnpm workspace",
    source: "pnpm@10",
    command: "pnpm",
    lock: "pnpm-lock.yaml",
    workspace: {
      "package.json": '{ "name": "shop", "private": true }',
      "pnpm-workspace.yaml": 'packages: ["apps/*", "packages/*"]\n',
    },
  },
  {
    name: "an npm workspace",
    source: "npm@11",
    command: "npm",
    lock: "package-lock.json",
    workspace: { "package.json": JSON.stringify(WORKSPACE) },
  },
]

for (const { name, source, command, lock, workspace, files } of CASES)
  test(`G2 setup, hook, doctor and removal with ${name}`, async ({ page }, info) => {
    const top = join(WORK, `packages ${info.testId.slice(-8)}`)
    const dir = workspace ? join(top, "apps/web") : top
    rmSync(top, { recursive: true, force: true })
    mkdirSync(dirname(dir), { recursive: true })
    cpSync(PLAYGROUND, dir, {
      recursive: true,
      filter: (path) => !/\/(node_modules|\.next|package-lock\.json)$/.test(path),
    })
    for (const [file, text] of Object.entries({ ...workspace, ...files }))
      writeFileSync(join(top, file), text)
    const shared = join(top, "packages/ui/Notice.tsx")
    if (workspace) {
      sharePackage(dir, shared, command)
      mkdirSync(join(top, ".git"))
    }
    const exec = (...args: string[]) => ["exec", "--yes", "--package", source, ...args]
    const hotpaint = (...args: string[]) =>
      run(dir, "npm", exec("--package", TARBALL, "--", "hotpaint", ...args))
    const read = (file: string) => readFileSync(join(dir, file), "utf8")
    try {
      const installed = run(top, "npm", exec("--", command, "install"))
      expect(installed.status, installed.output).toBe(0)
      const before = { pkg: read("package.json"), lock: readFileSync(join(top, lock), "utf8") }

      // A failed install leaves nothing behind, also where the lockfile is further up.
      const failed = hotpaint("init", "--from", join(WORK, "missing.tgz"))
      expect(failed.output).toContain("rolled back")
      expect(read("package.json")).toBe(before.pkg)
      expect(readFileSync(join(top, lock), "utf8")).toBe(before.lock)

      const set = hotpaint("init", "--from", TARBALL, "--agents", "claude,codex")
      expect(set.status, set.output).toBe(0)
      expect(set.output).toContain(`with ${command}`)
      expect(JSON.parse(read("package.json")).devDependencies.hotpaint).toBeTruthy()
      expect(readFileSync(join(top, lock), "utf8")).toContain("hotpaint")
      expect(hotpaint("init", "--agents", "claude,codex").output).toContain("already set up")

      const idle = hotpaint("doctor")
      expect(idle.status, idle.output).toBe(0)
      expect(idle.output).toContain("Not running")

      const server = await serve(dir, "npm", exec("--", command, "run", "dev"))
      try {
        await page.goto(server.url)
        await expect(page.locator("hotpaint-overlay .chip")).toHaveText("Hotpaint · Connected")
        // The command as it stands in the settings, the way Claude Code starts it.
        const hook = (file: string, project = dir) => {
          const text = readFileSync(join(project, ".claude/settings.local.json"), "utf8")
          return spawnSync("sh", ["-c", JSON.parse(text).hooks.PreToolUse[0].hooks[0].command], {
            cwd: "/",
            env: { ...process.env, CLAUDE_PROJECT_DIR: project },
            input: JSON.stringify({
              hook_event_name: "PreToolUse",
              session_id: "s",
              tool_use_id: file,
              tool_name: "Edit",
              cwd: project,
              tool_input: { file_path: join(realpathSync(top), file) },
            }),
            encoding: "utf8",
          })
        }
        const edited = workspace ? "apps/web/app/page.tsx" : "app/page.tsx"
        expect(hook(edited)).toMatchObject({ status: 0, stdout: "", stderr: "" })
        if (workspace) {
          await expect(page.locator("#shared")).toHaveText("Words of the package")
          // The first measurement of the page.
          await page.waitForTimeout(1500)
          // From an agent that was started at the top of the repository.
          expect(hook("packages/ui/Notice.tsx", top)).toMatchObject({ status: 0, stderr: "" })
          writeFileSync(
            shared,
            readFileSync(shared, "utf8").replace("Words of the package", "Edited in the package"),
          )
          await expect(
            page.locator("hotpaint-overlay .tag").filter({ hasText: "Claude" }),
          ).toBeVisible()
          await expect(page.locator("#shared")).toHaveText("Edited in the package")
        }
        const busy = hotpaint("doctor")
        expect(busy.status, busy.output).toBe(0)
        expect(busy.output).toMatch(/Claude: last heard \d+ s ago/)
        expect(busy.output).toContain("Codex: hooks are in place, but nothing was heard")
        expect(busy.output).toContain("1 page connected")
      } finally {
        await stop(server.child.pid!)
        await server.exited
      }

      const removed = hotpaint("remove")
      expect(removed.status, removed.output).toBe(0)
      expect(JSON.parse(read("package.json"))).toEqual(JSON.parse(before.pkg))
      expect(readFileSync(join(top, lock), "utf8")).not.toContain(basename(TARBALL))
      expect(existsSync(join(dir, ".claude"))).toBe(false)
      expect(existsSync(join(top, ".claude"))).toBe(false)
      expect(existsSync(join(top, ".codex"))).toBe(false)
      expect(existsSync(join(dir, "node_modules/hotpaint"))).toBe(false)
    } finally {
      rmSync(top, { recursive: true, force: true })
    }
  })

/** Makes the page of an app show a component of another package in its workspace. */
function sharePackage(dir: string, shared: string, command: string) {
  writeFileSync(
    join(dir, "next.config.ts"),
    'export default { transpilePackages: ["@shop/ui"], turbopack: { root: import.meta.dirname + "/../.." } }\n',
  )
  mkdirSync(dirname(shared), { recursive: true })
  writeFileSync(
    join(dirname(shared), "package.json"),
    JSON.stringify({ name: "@shop/ui", version: "1.0.0", exports: "./Notice.tsx" }),
  )
  writeFileSync(shared, 'export const Notice = () => <p id="shared">Words of the package</p>\n')
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
  manifest.dependencies["@shop/ui"] = command === "npm" ? "*" : "workspace:*"
  writeFileSync(join(dir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`)
  writeFileSync(
    join(dir, "app/page.tsx"),
    'import { Notice } from "@shop/ui"\n\nexport default function Page() {\n  return <Notice />\n}\n',
  )
}

/** End the dev server below the package manager, as Ctrl+C in a terminal reaches all of them. */
async function stop(pid: number) {
  const children = run(WORK, "pgrep", ["-P", String(pid)])
    .output.split("\n")
    .filter(Boolean)
  for (const child of children) await stop(Number(child))
  try {
    process.kill(pid, "SIGINT")
  } catch {
    // Ended together with its child.
  }
}
