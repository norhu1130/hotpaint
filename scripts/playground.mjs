/** The playground with the current build of Hotpaint in it, for the demo and the recordings. */
import { spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

export const repo = resolve(import.meta.dirname, "..")
const playground = join(repo, "playground/next-app")

/** @param {string} command @param {string[]} args @param {string} cwd */
export function sh(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" })
  if (result.status !== 0) throw new Error(`${command} failed\n${result.stdout}${result.stderr}`)
}

/** Build and pack the working copy. Returns the file. @param {string} work */
export function pack(work) {
  mkdirSync(work, { recursive: true })
  sh("npm", ["pack", "--pack-destination", work], repo)
  const { version } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"))
  return join(work, `hotpaint-${version}.tgz`)
}

/** Copy the playground and install its packages. One that is there already is kept. @param {string} app */
export function prepare(app) {
  if (existsSync(join(app, "node_modules/next"))) return
  rmSync(app, { recursive: true, force: true })
  cpSync(playground, app, {
    recursive: true,
    filter: (path) => !/\/(node_modules|\.next)$/.test(path),
  })
  sh("npm", ["install"], app)
}

/** Put the pages back as they are in the repository. @param {string} app */
export const resetPages = (app) =>
  cpSync(join(playground, "app"), join(app, "app"), { recursive: true, force: true })

/** Install the packed build and connect Claude Code. @param {string} app @param {string} tarball */
export function connect(app, tarball) {
  // `init` leaves an installed package alone, which can be an earlier build.
  sh("npm", ["install", "--save-dev", tarball], app)
  sh("npm", ["exec", "--", "hotpaint", "init", "--yes", "--from", tarball], app)
}

/** Start the app on a free port and wait until it serves requests. @param {string} app */
export async function startDev(app) {
  const cli = join(app, "node_modules/hotpaint/dist/cli.cjs")
  const dev = spawn(process.execPath, [cli, "dev", "--", "next", "dev", "-p", "0"], { cwd: app })
  /** @type {Promise<void>} */
  const closed = new Promise((done) => dev.once("close", () => done()))
  /** @type {string} */
  const url = await new Promise((found, failed) => {
    let text = ""
    const read = (/** @type {Buffer} */ chunk) => {
      text += chunk
      const match = /Local:\s+(http:\S+)/.exec(text)
      if (match && text.includes("Ready")) found(match[1])
    }
    dev.stdout.on("data", read)
    dev.stderr.on("data", read)
    void closed.then(() => failed(new Error(text)))
  })
  return { dev, url, closed }
}

/** One hook event, sent the way the agent would. */
function hook(app, agent, phase, id, file) {
  const child = spawn(process.execPath, [join(app, "node_modules/hotpaint/dist/hook.cjs"), agent], {
    cwd: app,
    env: { ...process.env, CLAUDE_PROJECT_DIR: app },
    stdio: ["pipe", "ignore", "ignore"],
  })
  child.stdin.end(
    JSON.stringify({
      session_id: "demo",
      cwd: app,
      hook_event_name: phase,
      tool_name: "Edit",
      tool_use_id: id,
      tool_input: { file_path: join(app, file) },
    }),
  )
  return new Promise((done) => child.once("close", done))
}

/** Write a file of the app as an agent does, between the two hooks of its tool. */
export async function editAs(agent, app, file, text) {
  const id = randomUUID()
  await hook(app, agent, "PreToolUse", id, file)
  writeFileSync(join(app, file), text)
  await hook(app, agent, "PostToolUse", id, file)
}
