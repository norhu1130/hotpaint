import { realpathSync } from "node:fs"
import { parseArgs } from "node:util"
import { dev } from "./dev"
import { init } from "./init"
import { UserError } from "./project"
import { remove } from "./remove"

declare const __HOTPAINT_VERSION__: string

const HELP = `Hotpaint ${__HOTPAINT_VERSION__}

  hotpaint init [--dry-run] [--from <package>]   Set up the Next.js app in this folder
  hotpaint dev -- next dev [options]             Start Next.js with Claude events
  hotpaint remove                                Undo the setup

  --from   Package or tarball to install. Defaults to hotpaint@${__HOTPAINT_VERSION__}.`

async function main(argv: string[]): Promise<number> {
  const root = realpathSync(process.cwd())
  const [command, ...rest] = argv
  switch (command) {
    case "init": {
      const { values } = parseArgs({
        args: rest,
        options: { "dry-run": { type: "boolean" }, from: { type: "string" } },
      })
      init(root, {
        dryRun: values["dry-run"] ?? false,
        from: values.from ?? `hotpaint@${__HOTPAINT_VERSION__}`,
      })
      return 0
    }
    case "dev":
      return dev(root, rest[0] === "--" ? rest.slice(1) : rest)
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
