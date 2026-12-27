import { realpathSync } from "node:fs"
import { parseArgs } from "node:util"
import { reviewApp } from "../review"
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
                                        Set up the app in this folder. Asks which
                                        agents you use and shows every change first
  hotpaint dev -- next dev [options]    Start Next.js with the events of your agents.
                                        An app with Vite is started as usual
  hotpaint run [--as <name>] -- <agent> [options]
                                        Start an agent that has no hooks. Every edit made
                                        while it runs carries its name
  hotpaint review [<branch>] [--pages <list>]
                                        Compare the app with how it was on another branch.
                                        Writes a report with animations and pictures
  hotpaint doctor                       Check the setup and the connection
  hotpaint remove                       Undo the setup

  --yes, -y  Skip the questions. This is the default in CI and without a terminal.
  --verbose  With --dry-run: also print the contents of new hook files.
  --agents   ${TARGETS.map(({ id }) => id).join(", ")}
             or all. Defaults to Claude Code and the agents found on this computer.
  --from     Package or tarball to install. Defaults to hotpaint@${__HOTPAINT_VERSION__}.

  For review:
  --pages    Paths to compare, such as /,/pricing. Defaults to /.
  --before, --after
             Addresses of versions that are running already, such as a preview deployment.
  --size     Size of the window. Defaults to 1280x800.
  --out      Folder of the report. Defaults to hotpaint-review.
  --install  Command that installs the packages of the old version.
  --start    Command that starts the app on the port in $PORT. Next.js, Nuxt and Vite need none.
  --browser  Path of Chrome.`

async function main(argv: string[]): Promise<number> {
  const root = realpathSync.native(process.cwd())
  const [command, ...rest] = argv
  // What follows `run` and `dev` is the command of another program, with options of its own.
  const own = command === "run" || command === "dev" ? rest.slice(0, 1) : rest
  if (own.includes("--help") || own.includes("-h")) {
    console.log(HELP)
    return 0
  }
  switch (command) {
    case "init": {
      const { values } = parseArgs({
        args: rest,
        options: {
          "dry-run": { type: "boolean" },
          verbose: { type: "boolean" },
          yes: { type: "boolean", short: "y" },
          from: { type: "string" },
          agents: { type: "string" },
        },
      })
      const done = await init(root, {
        dryRun: values["dry-run"] ?? false,
        from: values.from ?? `hotpaint@${__HOTPAINT_VERSION__}`,
        agents: values.agents,
        verbose: values.verbose ?? false,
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
    case "review": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          pages: { type: "string", multiple: true },
          before: { type: "string" },
          after: { type: "string" },
          size: { type: "string" },
          out: { type: "string" },
          install: { type: "string" },
          start: { type: "string" },
          browser: { type: "string" },
        },
      })
      if (positionals.length > 1) throw new UserError("Name one branch to compare with.")
      return reviewApp(root, { ...values, base: positionals[0] })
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
