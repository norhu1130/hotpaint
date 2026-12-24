import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { environmentFor, findManager, freshInstall } from "../cli/packages"
import { UserError } from "../cli/project"
import { messageOf } from "../shared/errors"
import { checkOut, findBase } from "./base"
import { Chrome, findChrome } from "./chrome"
import type { Size } from "./film"
import { clearFolder, summaryOf, writeReport } from "./report"
import { serve, type Site } from "./serve"
import { openTab, review, signIn, type Login, type Review } from "./visit"

type Options = {
  base?: string
  before?: string
  after?: string
  pages?: string[]
  size?: string
  out?: string
  install?: string
  start?: string
  browser?: string
}

const DEFAULT_SIZE = "1280x800"

function sizeOf(text = DEFAULT_SIZE): Size {
  const match = /^(\d{3,4})x(\d{3,4})$/.exec(text)
  if (!match) throw new UserError(`Cannot read the size ${text}. Write it like ${DEFAULT_SIZE}.`)
  return { width: Number(match[1]), height: Number(match[2]) }
}

function pagesOf(given: string[] = []): string[] {
  const pages = given.flatMap((part) => part.split(/[\s,]+/)).filter(Boolean)
  const wrong = pages.find((page) => !page.startsWith("/") || page.startsWith("//"))
  if (wrong) throw new UserError(`A page is given by its path, such as /pricing, not ${wrong}.`)
  return pages.length > 0 ? [...new Set(pages)] : ["/"]
}

/** As it was meant. A password with a bare `%` in it is taken as it is. */
function plain(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** An address without a slash at its end. A path in it goes in front of every page. */
function siteOf(address: string): { url: string; login: Login | null } {
  const url = URL.canParse(address) ? new URL(address) : null
  if (!url || !/^https?:$/.test(url.protocol))
    throw new UserError(`${address} is not an address that a browser can open.`)
  if (url.search || url.hash)
    throw new UserError("--before and --after take no `?` or `#`. Those belong to --pages.")
  const { origin } = url
  const [username, password] = [url.username, url.password].map(plain) as [string, string]
  return {
    url: origin + url.pathname.replace(/\/$/, ""),
    login: username || password ? { origin, username, password } : null,
  }
}

/** Run a command of the user in a shell. Null when it was successful, or else its output. */
function shell(
  command: string,
  { cwd, env, signal }: { cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal },
): Promise<string | null> {
  return new Promise((done) => {
    let output = ""
    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      signal,
      stdio: ["ignore", "pipe", "pipe"],
    })
    const keep = (chunk: Buffer) => (output = (output + chunk.toString("utf8")).slice(-3000))
    child.stdout.on("data", keep)
    child.stderr.on("data", keep)
    child.once("error", (error) => done(error.message))
    child.once("close", (code) => done(code === 0 ? null : output.trim() || `exit code ${code}`))
  })
}

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const

/** Whatever was started or made is taken back at the end, also when the user stops this. */
class Session {
  private undo: (() => unknown)[] = []
  private stopped = new AbortController()
  private interrupted = new Promise<never>((_, reject) =>
    this.signal.addEventListener("abort", () => reject(this.signal.reason), { once: true }),
  )
  private stop = () => this.stopped.abort(new UserError("Stopped."))

  constructor() {
    this.interrupted.catch(() => {})
    for (const signal of SIGNALS) process.on(signal, this.stop)
  }

  get signal(): AbortSignal {
    return this.stopped.signal
  }

  untilStopped<Result>(work: Promise<Result>): Promise<Result> {
    // After a stop nobody waits for it any more.
    work.catch(() => {})
    return Promise.race([work, this.interrupted])
  }

  /** Something that has to be ended, also if it only begins after the stop. */
  open<Thing>(opening: Promise<Thing>, close: (thing: Thing) => unknown): Promise<Thing> {
    this.atEnd(() => opening.then(close, () => {}))
    return this.untilStopped(opening)
  }

  atEnd(back: () => unknown) {
    this.undo.push(back)
  }

  async end() {
    for (const back of this.undo.toReversed())
      try {
        await back()
      } catch (error) {
        // The others still have to be taken back.
        console.warn(`Could not clean up: ${messageOf(error)}`)
      }
    for (const signal of SIGNALS) process.off(signal, this.stop)
  }
}

/** Check out the old version next to the new one and install its packages. Returns its folder. */
async function installBase(
  root: string,
  base: NonNullable<ReturnType<typeof findBase>>,
  command: string | undefined,
  session: Session,
): Promise<string> {
  console.log(`Getting the old version, ${base.commit} from ${base.ref}`)
  const copy = checkOut(root, base.commit)
  session.atEnd(() => copy.remove())
  const manager = findManager(copy.root)
  if (!command && "problem" in manager) throw new UserError(manager.problem)
  const install = command ?? ("problem" in manager ? "" : freshInstall(copy.root, manager))
  console.log(`Installing its packages with \`${install}\``)
  const env = "problem" in manager ? { ...process.env } : environmentFor(manager.name)
  // Without the packages for development an app cannot be started.
  delete env.NODE_ENV
  const failure = await shell(install, { cwd: copy.root, env, signal: session.signal })
  session.signal.throwIfAborted()
  if (failure !== null)
    throw new UserError(`The packages of the old version could not be installed.\n\n${failure}`)
  return copy.root
}

/** Compare two versions of the app page by page and write a report. */
export async function reviewApp(root: string, options: Options): Promise<number> {
  const pages = pagesOf(options.pages)
  const size = sizeOf(options.size)
  if (options.before && options.base)
    throw new UserError("Give either a branch or --before, not both.")
  const sites = {
    before: options.before ? siteOf(options.before) : null,
    after: options.after ? siteOf(options.after) : null,
  }
  const given = { before: sites.before?.url, after: sites.after?.url }
  const browser = findChrome(options.browser)
  const base = given.before ? null : findBase(root, options.base)
  const folder = resolve(root, options.out ?? "hotpaint-review")
  clearFolder(folder)

  const session = new Session()
  const start = (from: string) =>
    session.open<Site>(serve(from, options.start, session.signal), (site) => site.stop())

  try {
    let before = given.before
    if (base) {
      const copy = await installBase(root, base, options.install, session)
      console.log("Starting the old version")
      before = (await start(copy)).url
    }
    let { after } = given
    if (!after) {
      console.log("Starting the new version")
      after = (
        await start(root).catch((error: unknown) => {
          if (error instanceof UserError && !session.signal.aborted)
            error.message += "\n\nIf it is running already, give its address with --after."
          throw error
        })
      ).url
    }

    const chrome = await session.open(Chrome.start(browser), (started) => started.close())
    const script = readFileSync(join(__dirname, "review.js"), "utf8")
    const tab = await openTab(chrome, script, size)
    await signIn(
      tab,
      [sites.before?.login, sites.after?.login].filter((login) => login != null),
    )
    const studio = await chrome.open()
    const reviews: Review[] = []
    for (const page of pages) {
      const looking = review({ tab, studio }, { before: before!, after }, page, size)
      const result = await session.untilStopped(looking)
      console.log(`${page}  ${summaryOf(result)}`)
      for (const note of result.notes) console.log(`   ${note}`)
      reviews.push(result)
    }
    const from = base ? `${base.commit} from ${base.ref}` : before
    const to = given.after ?? "this folder"
    const title = `${from} compared with ${to}, ${size.width} × ${size.height}`
    const report = writeReport(folder, title, reviews)
    console.log(`\nReport: ${relative(root, report)}`)
    return reviews.some((made) => made.after === null) ? 1 : 0
  } finally {
    await session.end()
  }
}
