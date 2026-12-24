import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { WebSocket } from "ws"
import { UserError } from "../cli/project"
import { messageOf } from "../shared/errors"

const START_TIMEOUT = 30_000

function installed(): string[] {
  if (process.platform === "darwin")
    return ["", homedir()].flatMap((home) =>
      ["Google Chrome", "Chromium", "Microsoft Edge"].map(
        (name) => `${home}/Applications/${name}.app/Contents/MacOS/${name}`,
      ),
    )
  if (process.platform === "win32")
    return [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]
      .filter((folder) => folder !== undefined)
      .flatMap((folder) => [
        join(folder, "Google/Chrome/Application/chrome.exe"),
        join(folder, "Microsoft/Edge/Application/msedge.exe"),
      ])
  return ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].flatMap((name) =>
    (process.env.PATH ?? "").split(delimiter).map((folder) => join(folder, name)),
  )
}

/** The Chrome of this computer. Hotpaint does not download one. */
export function findChrome(given = process.env.CHROME_PATH): string {
  if (given) {
    if (!existsSync(given)) throw new UserError(`There is no browser at ${given}.`)
    return given
  }
  const found = installed().find((path) => existsSync(path))
  if (!found)
    throw new UserError("Found no Chrome. Install it, or give the path of one with --browser.")
  return found
}

function discardProfile(folder: string) {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  } catch {
    // A helper process of the browser still writes there. The system empties this place itself.
  }
}

const closedEarly = () =>
  new UserError(
    "The browser was closed before the review was done. If nobody closed it, another program on this computer may end browsers without a window. Try another one with --browser.",
  )

type Reply = { id?: number; sessionId?: string; method?: string; params?: object; result?: object }
type Waiting = { resolve(result: object): void; reject(error: Error): void }

/** A page went away while something ran in it, which a reload does as well. */
export class PageGone extends Error {}

/** One tab, driven over the protocol of the developer tools. */
export class Tab {
  private listeners = new Map<string, Set<(params: never) => void>>()

  constructor(
    private browser: Chrome,
    readonly session: string,
  ) {}

  send<Result = object>(method: string, params: object = {}): Promise<Result> {
    return this.browser.send(method, params, this.session) as Promise<Result>
  }

  get gone(): Promise<never> {
    return this.browser.gone
  }

  on<Params>(event: string, listener: (params: Params) => void): () => void {
    const all = this.listeners.get(event) ?? new Set()
    this.listeners.set(event, all.add(listener))
    return () => all.delete(listener)
  }

  emit(event: string, params: object) {
    for (const listener of this.listeners.get(event) ?? []) listener(params as never)
  }

  /** Run an expression in the page and wait for what it returns, which must be plain data. */
  async run<Result>(expression: string): Promise<Result> {
    let reply
    try {
      reply = await this.send<{
        result: { value: Result }
        exceptionDetails?: { text: string; exception?: { description?: string } }
      }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
    } catch (error) {
      const text = messageOf(error)
      if (/context|navigated|Promise was collected/i.test(text)) throw new PageGone(text)
      throw error
    }
    const { exceptionDetails, result } = reply
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
}

/** A Chrome of its own, without the profile of the user. */
export class Chrome {
  private tabs = new Map<string, Tab>()
  private waiting = new Map<number, Waiting>()
  private calls = 0
  /** Rejects when the browser goes away, for whoever waits for something else than a reply. */
  readonly gone: Promise<never>

  private constructor(
    private child: ChildProcess,
    private socket: WebSocket,
    private profile: string,
  ) {
    socket.on("message", (data) => {
      const { id, sessionId, method, params, result, ...rest } = JSON.parse(String(data)) as Reply
      if (id === undefined) {
        if (method && sessionId) this.tabs.get(sessionId)?.emit(method, params ?? {})
        return
      }
      const call = this.waiting.get(id)
      this.waiting.delete(id)
      const { error } = rest as { error?: { message: string } }
      if (error) call?.reject(new Error(error.message))
      else call?.resolve(result ?? {})
    })
    this.gone = new Promise((_, reject) => socket.once("close", () => reject(closedEarly())))
    this.gone.catch(() => {})
    socket.on("error", () => {})
    socket.on("close", () => {
      for (const call of this.waiting.values()) call.reject(closedEarly())
      this.waiting.clear()
    })
  }

  static async start(path: string): Promise<Chrome> {
    const profile = mkdtempSync(join(tmpdir(), "hotpaint-chrome-"))
    const child = spawn(
      path,
      [
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--hide-scrollbars",
        "--mute-audio",
        "--force-color-profile=srgb",
        // Its sandbox does not start for root, as in most containers.
        ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    )
    const discard = async () => {
      if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
        const closed = new Promise((resolve) => child.once("exit", resolve))
        child.kill()
        await closed
      }
      discardProfile(profile)
    }
    try {
      const address = await new Promise<string>((resolve, reject) => {
        let output = ""
        const fail = () => {
          clearTimeout(timer)
          reject(new UserError(`The browser did not start.\n${output.trim()}`))
        }
        const timer = setTimeout(fail, START_TIMEOUT)
        child.once("error", fail)
        child.once("exit", fail)
        child.stderr.on("data", (chunk: Buffer) => {
          output = (output + chunk.toString("utf8")).slice(-4000)
          const found = /DevTools listening on (ws:\S+)/.exec(output)?.[1]
          if (!found) return
          clearTimeout(timer)
          resolve(found)
        })
      })
      const socket = new WebSocket(address, { maxPayload: 512 * 1024 * 1024 })
      await new Promise((resolve, reject) => {
        socket.once("open", resolve)
        socket.once("error", reject)
      })
      return new Chrome(child, socket, profile)
    } catch (error) {
      await discard()
      throw error
    }
  }

  send(method: string, params: object = {}, sessionId?: string): Promise<object> {
    const id = ++this.calls
    return new Promise((resolve, reject) => {
      if (this.socket.readyState !== WebSocket.OPEN) return reject(closedEarly())
      this.waiting.set(id, { resolve, reject })
      this.socket.send(JSON.stringify({ id, method, params, sessionId }))
    })
  }

  async open(): Promise<Tab> {
    const { targetId } = (await this.send("Target.createTarget", {
      url: "about:blank",
      // Chrome draws nothing in a tab that is behind another one.
      newWindow: true,
    })) as {
      targetId: string
    }
    const { sessionId } = (await this.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    })) as { sessionId: string }
    const tab = new Tab(this, sessionId)
    this.tabs.set(sessionId, tab)
    return tab
  }

  async close() {
    const { child, socket, profile } = this
    if (child.exitCode === null && child.signalCode === null) {
      // Its helper processes can hold the output open for longer, so "close" may never come.
      const closed = new Promise((resolve) => child.once("exit", resolve))
      // Asked first, it takes its helper processes along.
      await Promise.race([this.send("Browser.close").catch(() => {}), closed])
      const timer = setTimeout(() => child.kill("SIGKILL"), 3000)
      await closed
      clearTimeout(timer)
    }
    socket.terminate()
    discardProfile(profile)
  }
}
