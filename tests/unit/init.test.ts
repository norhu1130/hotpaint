import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { delimiter, join } from "node:path"
import { afterEach, expect, test, vi } from "vitest"
import { init } from "../../src/cli/init"
import { tempFolder } from "./folder"

const { PATH } = process.env
afterEach(() => void (process.env.PATH = PATH))

/** An app, and an `npm` that writes settings of Claude Code while it installs. */
function app(status: number) {
  const root = realpathSync(tempFolder("init"))
  const pkg = { scripts: { dev: "vite" }, devDependencies: { react: "^19.0.0", vite: "^8.0.0" } }
  writeFileSync(join(root, "package.json"), JSON.stringify(pkg))
  writeFileSync(join(root, "package-lock.json"), "{}")
  writeFileSync(
    join(root, "vite.config.ts"),
    'import a from "a"\nexport default { plugins: [a()] }\n',
  )
  mkdirSync(join(root, "node_modules/vite"), { recursive: true })
  writeFileSync(
    join(root, "node_modules/vite/package.json"),
    '{ "name": "vite", "version": "8.0.0", "bin": { "vite": "x.js" } }',
  )
  writeFileSync(join(root, "node_modules/vite/x.js"), "")
  const bin = tempFolder("bin")
  const script = `#!/bin/sh
mkdir -p .claude/agents
echo x > .claude/agents/x.md
echo '{ "permissions": { "allow": ["Bash(ls)"] } }' > .claude/settings.local.json
exit ${status}
`
  writeFileSync(join(bin, "npm"), script)
  chmodSync(join(bin, "npm"), 0o755)
  process.env.PATH = `${bin}${delimiter}${PATH}`
  vi.spyOn(console, "log").mockImplementation(() => {})
  return root
}
const options = { dryRun: false, from: "hotpaint", agents: "claude", verbose: false, yes: true }

test("what somebody else wrote during an install that failed stays", async () => {
  const root = app(1)
  await expect(init(root, options)).rejects.toThrow(/All changes were rolled back/)
  expect(existsSync(join(root, ".claude/agents/x.md"))).toBe(true)
  expect(readFileSync(join(root, ".claude/settings.local.json"), "utf8")).toContain("Bash(ls)")
  expect(readFileSync(join(root, "vite.config.ts"), "utf8")).not.toContain("hotpaint")
  expect(existsSync(join(root, ".hotpaint"))).toBe(false)
})

test("what somebody else wrote during an install is merged with", async () => {
  const root = app(0)
  await init(root, options)
  const settings = readFileSync(join(root, ".claude/settings.local.json"), "utf8")
  expect(settings).toContain("Bash(ls)")
  expect(settings).toContain("hotpaint/hook")
})
