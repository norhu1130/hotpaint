import { realpathSync } from "node:fs"
import { parseArgs } from "node:util"
import { TARGETS } from "./agents"
import { dev } from "./dev"
import { doctor } from "./doctor"
import { init } from "./init"
import { UserError } from "./project"
import { remove } from "./remove"
import { runAgent } from "./run"

declare const __HOTPAINT_VERSION__: string

const HELP = `Hotpaint ${__HOTPAINT_VERSION__}

  hotpaint init [--yes] [--dry-run] [--agents <list>] [--from <package>]
                                        Set up the app in this folder, Next.js or Vite with
                                        React. Asks which
                                        agents you use and shows every change first
  hotpaint dev -- next dev [options]    Start Next.js with the events of your agents.
                                        An app with Vite is started as usual
  hotpaint run [--as <name>] -- <agent> [options]
                                        Start an agent that has no hooks. Every edit made
                                        while it runs carries its name
  hotpaint doctor                       Check the setup and the connection
  hotpaint remove                       Undo the setup

  --yes, -y  Do not ask. Also the case in CI and without a terminal.
  --agents   ${TARGETS.map(({ id }) => id).join(", ")}
             or all. Defaults to Claude Code and the agents found on this computer.
  --from     Package or tarball to install. Defaults to hotpaint@${__HOTPAINT_VERSION__}.`

async function main(argv: string[]): Promise<number> {
  const root = realpathSync(process.cwd())
  const [command, ...rest] = argv
  switch (command) {
    case "init": {
      const { values } = parseArgs({
        args: rest,
        options: {
          "dry-run": { type: "boolean" },
          yes: { type: "boolean", short: "y" },
          from: { type: "string" },
          agents: { type: "string" },
        },
      })
      const done = await init(root, {
        dryRun: values["dry-run"] ?? false,
        from: values.from ?? `hotpaint@${__HOTPAINT_VERSION__}`,
        agents: values.agents,
        yes: values.yes ?? false,
      })
      return done ? 0 : 1
    }
    case "dev":
      return dev(root, rest[0] === "--" ? rest.slice(1) : rest)
    case "run": {
      const split = rest.indexOf("--")
      const { values } = parseArgs({
        args: split < 0 ? [] : rest.slice(0, split),
        options: { as: { type: "string" } },
      })
      return runAgent(root, split < 0 ? rest : rest.slice(split + 1), values.as)
    }
    case "doctor":
      parseArgs({ args: rest, options: {} })
      return (await doctor(root)) ? 0 : 1
    case "remove":
      parseArgs({ args: rest, options: {} })
      return (await remove(root)) ? 0 : 1
    case "--version":
    case "-v":
      console.log(__HOTPAINT_VERSION__)
      return 0
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(HELP)
      return 0
    default:
      throw new UserError(`Unknown command: ${command}\n\n${HELP}`)
  }
}

main(process.argv.slice(2)).then(
  (status) => {
    process.exitCode = status
  },
  (error: unknown) => {
    const known =
      error instanceof UserError ||
      (error as NodeJS.ErrnoException)?.code?.startsWith("ERR_PARSE_ARGS")
    console.error(known ? (error as Error).message : error)
    process.exitCode = 1
  },
)
