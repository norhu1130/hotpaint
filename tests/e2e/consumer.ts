import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { stripVTControlCharacters } from "node:util"

export const REPO = resolve(import.meta.dirname, "../..")
/** The space is deliberate: every run also covers quoting. */
export const WORK = join(tmpdir(), "hotpaint e2e")
const { version } = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"))
export const TARBALL = join(WORK, `hotpaint-${version}.tgz`)
export const PLAYGROUND = join(REPO, "playground/next-app")
/** The playground with its lockfile normalized by the npm under test. */
export const CLEAN = join(WORK, "clean")
/** Another version of Next.js to test with, such as 15.3. The playground has the current one. */
export const NEXT = process.env.HOTPAINT_NEXT
export const TEMPLATE = join(WORK, "template")

export function run(cwd: string, command: string, args: string[], env = process.env) {
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8" })
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

export function mustRun(cwd: string, command: string, args: string[]) {
  const { status, output } = run(cwd, command, args)
  if (status !== 0) throw new Error(`${command} ${args.join(" ")} exited ${status}\n${output}`)
  return output
}

/** Copy an app without build output. Uses file clones where the disk supports them. */
export function copyApp(from: string, to: string) {
  rmSync(to, { recursive: true, force: true })
  mkdirSync(WORK, { recursive: true })
  if (process.platform === "darwin") mustRun(WORK, "cp", ["-cR", from, to])
  else cpSync(from, to, { recursive: true, verbatimSymlinks: true })
  for (const output of [".next", ".nuxt", ".output", ".svelte-kit", ".react-router"])
    rmSync(join(to, output), { recursive: true, force: true })
}

export type Server = {
  url: string
  child: ChildProcess
  output: () => string
  exited: Promise<number | null>
  stop: (signal?: NodeJS.Signals) => Promise<number | null>
}

/**
 * Start a command that prints the banner of a dev server and wait until it serves requests.
 * React Router has no word that says so. Its address comes last.
 */
export async function serve(
  cwd: string,
  command: string,
  args: string[],
  ready = /ready/i,
): Promise<Server> {
  // npm passes a signal on to a shell, and not every shell passes it on to the server. As with
  // Ctrl+C in a terminal, all of them get it.
  const group = command === "npm"
  const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"], detached: group })
  let output = ""
  const exited = new Promise<number | null>((done) => child.once("close", (code) => done(code)))
  const url = await new Promise<string>((found, failed) => {
    const read = (chunk: Buffer) => {
      output = stripVTControlCharacters(output + chunk)
      const match = /Local:\s+(http:\/\/\S+)/.exec(output)
      if (match && ready.test(output)) found(match[1]!)
    }
    child.stdout.on("data", read)
    child.stderr.on("data", read)
    void exited.then((code) => failed(new Error(`Server exited ${code}\n${output}`)))
  })
  return {
    url,
    child,
    output: () => output,
    exited,
    stop(signal = "SIGINT") {
      if (child.exitCode === null && child.signalCode === null)
        process.kill(group ? -child.pid! : child.pid!, signal)
      return exited
    },
  }
}

export const hotpaintDev = (cwd: string, args: string[] = ["-p", "0"]) =>
  serve(cwd, process.execPath, [
    "node_modules/hotpaint/dist/cli.cjs",
    "dev",
    "--",
    "next",
    "dev",
    ...args,
  ])
