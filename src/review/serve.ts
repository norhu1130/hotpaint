import { spawn, type ChildProcess } from "node:child_process"
import { createServer, type AddressInfo } from "node:net"
import { stripVTControlCharacters } from "node:util"
import { findNextDev, findPackage, readPackage, UserError } from "../cli/project"

const READY_TIMEOUT = 120_000
const POLL = 200
const GRACE = 4000
const TAIL = 3000

export type Site = { url: string; stop(): Promise<void> }
type Command = { program: string; args: string[]; shell: boolean }

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, () => {
      const { port } = server.address() as AddressInfo
      server.close(() => resolve(port))
    })
  })

/** The flags of `next dev` in the scripts, such as `--webpack`, without its address. */
function nextFlags(script: string | undefined): string[] {
  const flags = findNextDev(script ?? "")?.args ?? []
  const kept: string[] = []
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i]!
    if (["-p", "--port", "-H", "--hostname"].includes(flag)) i++
    // No shell reads them here, so what only a shell understands is left out.
    else if (!/^(-p\d|--port=|--hostname=)|[^\w@%+=:,./-]/.test(flag)) kept.push(flag)
  }
  return kept
}

type Starter = {
  /** The package that brings the command, and the command where its name is another one. */
  name: string
  command?: string
  args: (port: string, script: string | undefined) => string[]
}

/** The first one that an app asks for starts it. Most of them bring Vite with them. */
const STARTERS: Starter[] = [
  { name: "next", args: (port, script) => ["dev", ...nextFlags(script), "-p", port] },
  { name: "nuxt", args: (port) => ["dev", "--port", port] },
  {
    name: "@react-router/dev",
    command: "react-router",
    args: (port) => ["dev", "--port", port, "--strictPort"],
  },
  { name: "vite", args: (port) => ["--port", port, "--strictPort"] },
]

function commandFor(root: string, start: string | undefined, port: number): Command {
  if (start) return { program: start, args: [], shell: true }
  const { dependencies, devDependencies, scripts } = readPackage(root)
  const declared = { ...dependencies, ...devDependencies }
  const starter = STARTERS.find(({ name }) => declared[name] !== undefined)
  if (!starter)
    throw new UserError(
      "Cannot tell how to start this app. Set the command with --start, as in --start 'npm run dev -- --port $PORT'.",
    )
  const found = findPackage(root, starter.name, starter.command)
  if (!found) throw new UserError("The packages of this app are not installed.")
  const args = starter.args(String(port), scripts?.dev)
  return { program: process.execPath, args: [found.bin, ...args], shell: false }
}

function kill(child: ChildProcess, signal: NodeJS.Signals) {
  try {
    // The whole group: a shell or a package manager does not pass every signal on.
    if (process.platform === "win32") child.kill(signal)
    else process.kill(-child.pid!, signal)
  } catch {
    // Already gone.
  }
}

/** Start a version of the app on a port of its own and wait until it answers. */
export async function serve(
  root: string,
  start: string | undefined,
  signal: AbortSignal,
): Promise<Site> {
  const port = await freePort()
  const { program, args, shell } = commandFor(root, start, port)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    BROWSER: "none",
    NEXT_TELEMETRY_DISABLED: "1",
    NUXT_TELEMETRY_DISABLED: "1",
  }
  delete env.NODE_ENV
  const child = spawn(program, args, {
    cwd: root,
    env,
    shell,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  })
  let output = ""
  const keep = (chunk: Buffer) => {
    output = (output + stripVTControlCharacters(chunk.toString("utf8"))).slice(-TAIL)
  }
  child.stdout.on("data", keep)
  child.stderr.on("data", keep)
  let ended = false
  const closed = new Promise<void>((resolve) => {
    const end = () => {
      ended = true
      resolve()
    }
    child.once("error", end)
    child.once("close", end)
  })
  const stop = async () => {
    kill(child, "SIGTERM")
    const timer = setTimeout(() => kill(child, "SIGKILL"), GRACE)
    await closed
    clearTimeout(timer)
  }

  const url = `http://localhost:${port}`
  const until = Date.now() + READY_TIMEOUT
  while (!ended && !signal.aborted && Date.now() < until) {
    const ready = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    }).then(
      () => true,
      () => false,
    )
    if (ready) return { url, stop }
    await new Promise((resolve) => setTimeout(resolve, POLL))
  }
  const crashed = ended
  await stop()
  signal.throwIfAborted()
  throw new UserError(
    `The app in ${root} ${crashed ? "stopped" : `did not answer on port ${port}`}.\n\n${output.trim()}`,
  )
}
