import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { findManager, freshInstall } from "../cli/packages"
import { UserError } from "../cli/project"
import { checkOut, findBase } from "./base"
import { Chrome, findChrome } from "./chrome"
import type { Size } from "./film"
import { clearFolder, summaryOf, writeReport } from "./report"
import { serve, type Site } from "./serve"
import { openTab, review, type Review } from "./visit"

export type Options = {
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

/** The address without a slash at its end. A path in it goes in front of every page. */
function siteOf(address: string): string {
  const url = URL.canParse(address) ? new URL(address) : null
  if (!url || !/^https?:$/.test(url.protocol))
    throw new UserError(`${address} is not an address that a browser can open.`)
  return url.origin + url.pathname.replace(/\/$/, "")
}

/** Run a command of the user in a shell. Null when it was successful, or else its output. */
function shell(command: string, cwd: string, signal: AbortSignal): Promise<string | null> {
  return new Promise((done) => {
    let output = ""
    const child = spawn(command, { cwd, shell: true, signal, stdio: ["ignore", "pipe", "pipe"] })
    const keep = (chunk: Buffer) => (output = (output + chunk.toString("utf8")).slice(-3000))
    child.stdout.on("data", keep)
    child.stderr.on("data", keep)
    child.once("error", (error) => done(error.message))
    child.once("close", (code) => done(code === 0 ? null : output.trim() || `exit code ${code}`))
  })
}

/** Compare two versions of the app page by page and write a report. */
export async function reviewApp(root: string, options: Options): Promise<number> {
  const pages = pagesOf(options.pages)
  const size = sizeOf(options.size)
  if (options.before && options.base)
    throw new UserError("Give either a branch or --before, not both.")
  const given = {
    before: options.before && siteOf(options.before),
    after: options.after && siteOf(options.after),
  }
  const browser = findChrome(options.browser)
  const base = given.before ? null : findBase(root, options.base)
  const folder = resolve(root, options.out ?? "hotpaint-review")
  clearFolder(folder)

  // Whatever was started or made is taken back, also when the user stops this.
  const undo: (() => unknown)[] = []
  const stopped = new AbortController()
  const stop = () => stopped.abort(new UserError("Stopped."))
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop)
  const interrupted = new Promise<never>((_, reject) =>
    stopped.signal.addEventListener("abort", () => reject(stopped.signal.reason), { once: true }),
  )
  interrupted.catch(() => {})
  /** Something that has to be ended, also if it only begins after the stop. */
  const open = async <Thing>(opening: Promise<Thing>, close: (thing: Thing) => unknown) => {
    undo.push(() => opening.then(close, () => {}))
    return Promise.race([opening, interrupted])
  }
  const start = (from: string) =>
    open<Site>(serve(from, options.start, stopped.signal), (site) => site.stop())

  try {
    let before = given.before
    if (base) {
      console.log(`Getting the old version, ${base.commit} from ${base.ref}`)
      const copy = checkOut(root, base.commit)
      undo.push(() => copy.remove())
      const manager = findManager(copy.root)
      if (!options.install && "problem" in manager) throw new UserError(manager.problem)
      const install =
        options.install ?? ("problem" in manager ? "" : freshInstall(copy.root, manager))
      console.log(`Installing its packages with \`${install}\``)
      const failure = await shell(install, copy.root, stopped.signal)
      stopped.signal.throwIfAborted()
      if (failure !== null)
        throw new UserError(`The packages of the old version could not be installed.\n\n${failure}`)
      console.log("Starting the old version")
      before = (await start(copy.root)).url
    }
    let { after } = given
    if (!after) {
      console.log("Starting the new version")
      after = (
        await start(root).catch((error: unknown) => {
          if (error instanceof UserError && !stopped.signal.aborted)
            error.message += "\n\nIf it is running already, give its address with --after."
          throw error
        })
      ).url
    }

    const chrome = await open(Chrome.start(browser), (chrome) => chrome.close())
    const script = readFileSync(join(__dirname, "review.js"), "utf8")
    const tab = await openTab(chrome, script, size)
    const studio = await chrome.open()
    const reviews: Review[] = []
    for (const page of pages) {
      const looking = review({ tab, studio }, { before: before!, after }, page, size)
      looking.catch(() => {})
      const result = await Promise.race([looking, interrupted])
      console.log(`${page}  ${summaryOf(result)}`)
      reviews.push(result)
    }
    const title = `${base ? `${base.commit} from ${base.ref}` : given.before} compared with ${given.after ?? "this folder"}, ${size.width} × ${size.height}`
    const report = writeReport(folder, title, reviews)
    console.log(`\nReport: ${relative(root, report)}`)
    return reviews.some(({ after }) => after === null) ? 1 : 0
  } finally {
    for (const back of undo.reverse()) await back()
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.off(signal, stop)
  }
}
