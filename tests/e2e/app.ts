import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { expect, type Page } from "@playwright/test"
import { test as base } from "./base"
import { copyApp, hotpaintDev, mustRun, NEXT, TEMPLATE, WORK, type Server } from "./consumer"

export type Box = { x: number; y: number; width: number; height: number }
export type Sample = {
  t: number
  /** When the frame began. Animations go by this time. */
  clock: number
  h1: string | null
  outline: Box | null
  /** Every outline that is shown. */
  outlines: Box[]
  pointer: Box | null
  tag: string | null
  proxies: number
  proxy: Box | null
  proxyText: string
  proxyColor: string | null
  /** Color of the text on the copy. */
  lineColor: string | null
  marked: string | null
  clipped: boolean
  /** Every old text selected in this frame. */
  allMarked: string[]
  pointers: number
  tags: number
  /** Text after the name in the tag. */
  note: string
  bands: Box[]
  ghosts: number
  scan: Box | null
  frame: boolean
  dashed: boolean
  outlineTransform: string | null
  lines: number
  proxyBorder: string | null
  /** Where three real elements of the recipes page are: they must go along with their cue. */
  padded: Box | null
  turned: Box | null
  item: Box | null
  /** Color of the heading that a stylesheet styles. */
  h2Color: string | null
  /** Real elements of the live page, by name. */
  live: Record<
    "card" | "sized" | "long" | "below" | "last" | "panel" | "first" | "after",
    Box | null
  >
  cardColor: string | null
  /** Opacity of the paragraph that is added to the live page. */
  freshOpacity: string | null
  /** Old text of several lines, drawn over the new one. */
  block: string | null
  /** Words of what is drawn in place of removed elements. */
  pieces: string[]
  pageColor: string
  /** First of the many items of the crowded page. */
  crowd: Box | null
}

declare global {
  interface Window {
    /** One for each frame since the page was opened, see `record`. */
    samples: Sample[]
    /** What single tests leave on the page to come back to. */
    putForward: (ms: number) => void
    breakOff: (broken: boolean, hurry?: boolean) => void
    turnTab: (hidden: boolean) => void
    next?: { router: { push: (path: string) => void } }
    probe: { t: number; cue: string; value: string }[]
    seen: { clock: number; box: number; words: number }[]
    old: Element
    same?: boolean
  }
}

type Phase = "PreToolUse" | "PostToolUse" | "PostToolUseFailure"
export type TraceItem =
  | { t: number; type: "file"; path: string; content: string | null }
  | { t: number; type: "hook"; payload: Record<string, unknown> }

export type Payload = {
  phase: Phase
  id: string
  file: string
  tool?: "Edit" | "Write"
  old?: string
}

/**
 * Reads the page once per frame, as the browser is about to paint it. It observes only and
 * never triggers anything.
 */
function record() {
  const samples: Sample[] = (window.samples = [])
  const boxOf = (element: Element | null | undefined) => {
    if (!element || getComputedStyle(element).display === "none") return null
    const { x, y, width, height } = element.getBoundingClientRect()
    return { x, y, width, height }
  }
  const read = () => {
    const root = document.querySelector("hotpaint-overlay")?.shadowRoot
    const paragraphs = document.querySelectorAll("main > p")
    const byId = (id: string) => boxOf(document.getElementById(id))
    const card = document.getElementById("card")
    const fresh = document.getElementById("fresh")
    const proxy = root?.querySelector(".proxy")
    const tag = root?.querySelector(".tag")
    const mark = root?.querySelector<HTMLElement>(".marked")
    const mask = mark?.closest<HTMLElement>(".mask")
    samples.push({
      t: performance.now(),
      clock: Number(document.timeline.currentTime),
      h1: document.querySelector("h1")?.textContent ?? null,
      outline: boxOf(root?.querySelector(".selection")),
      outlines: [...(root?.querySelectorAll(".selection") ?? [])].flatMap((n) => boxOf(n) ?? []),
      pointer: boxOf(root?.querySelector(".pointer")),
      tag: boxOf(tag) ? tag!.textContent : null,
      proxies: root?.querySelectorAll(".proxy, .mask").length ?? 0,
      proxy: boxOf(proxy),
      proxyText: root?.querySelector(".line span:first-child")?.textContent ?? "",
      proxyColor: proxy ? getComputedStyle(proxy).backgroundColor : null,
      lineColor: proxy?.firstElementChild ? getComputedStyle(proxy.firstElementChild).color : null,
      marked: mark?.textContent ?? null,
      clipped:
        mark && mask
          ? mark.getBoundingClientRect().right > mask.getBoundingClientRect().right + 1 &&
            getComputedStyle(mask).overflow !== "visible"
          : false,
      allMarked: [...(root?.querySelectorAll(".marked") ?? [])].map(
        (node) => node.textContent ?? "",
      ),
      pointers: [...(root?.querySelectorAll(".pointer") ?? [])].filter(boxOf).length,
      tags: [...(root?.querySelectorAll(".tag") ?? [])].filter(boxOf).length,
      note: boxOf(tag) ? (root?.querySelector(".note")?.textContent ?? "") : "",
      bands: [...(root?.querySelectorAll(".band") ?? [])].flatMap((node) => boxOf(node) ?? []),
      ghosts: root?.querySelectorAll(".ghost").length ?? 0,
      scan: boxOf(root?.querySelector(".scan")),
      frame: Boolean(root?.querySelector(".frame")),
      dashed: Boolean([...(root?.querySelectorAll(".selection[data-dashed]") ?? [])].find(boxOf)),
      outlineTransform: (() => {
        const outline = [...(root?.querySelectorAll(".selection") ?? [])].find(boxOf)
        return outline ? getComputedStyle(outline).transform : null
      })(),
      lines: root?.querySelectorAll(".line").length ?? 0,
      proxyBorder: proxy ? getComputedStyle(proxy).borderTopColor : null,
      padded: boxOf(paragraphs[2]),
      turned: boxOf(paragraphs[3]),
      item: boxOf(document.querySelector("main li")),
      h2Color: (() => {
        const heading = document.querySelector("h2")
        return heading ? getComputedStyle(heading).color : null
      })(),
      live: {
        card: byId("card"),
        sized: byId("sized"),
        long: byId("long"),
        below: byId("below"),
        last: boxOf(document.querySelector("#gapped li:last-child")),
        panel: byId("panel"),
        first: boxOf(document.querySelector("#panel > p")),
        after: byId("after"),
      },
      cardColor: card ? getComputedStyle(card).backgroundColor : null,
      freshOpacity: fresh ? getComputedStyle(fresh).opacity : null,
      block: root?.querySelector(".block")?.textContent ?? null,
      pieces: [...(root?.querySelectorAll(".piece") ?? [])].map((node) => node.textContent ?? ""),
      pageColor: document.body ? getComputedStyle(document.body).backgroundColor : "",
      crowd: boxOf(document.querySelector("main > div > span")),
    })
  }
  // Reports once for everything it begins to observe, after all animation callbacks of the
  // frame. Reading in one of those would miss what the ones after it still change.
  const beforePaint = new ResizeObserver(read)
  const next = () => {
    requestAnimationFrame(next)
    if (!document.documentElement) return
    beforePaint.unobserve(document.documentElement)
    beforePaint.observe(document.documentElement)
  }
  next()
}

/** How many frames of a smooth 60 per second a time is. A busy computer shows fewer. */
export const framesIn = (duration: number) => Math.max(1, duration / (1000 / 60))

export class App {
  private originals = new Map<string, string | null>()
  constructor(
    readonly dir: string,
    readonly server: Server,
    readonly page: Page,
  ) {}

  async open(path = "/") {
    await this.page.addInitScript(record)
    await this.page.goto(new URL(path, this.server.url).href)
    await expect(this.chip).toHaveText("Hotpaint · Connected")
    await this.baseline()
  }

  /** Time for the page to be still long enough to count as a baseline. */
  baseline() {
    return this.page.waitForTimeout(700)
  }

  get chip() {
    return this.page.locator("hotpaint-overlay .chip")
  }

  /** Change a real source file on disk. */
  write(file: string, ...replacements: [string, string][]) {
    const path = join(this.dir, file)
    let text = readFileSync(path, "utf8")
    if (!this.originals.has(path)) this.originals.set(path, text)
    for (const [from, to] of replacements) {
      if (!text.includes(from)) throw new Error(`${file} does not contain ${from}`)
      text = text.replace(from, to)
    }
    writeFileSync(path, text)
  }

  read(file: string) {
    return readFileSync(join(this.dir, file), "utf8")
  }

  restore() {
    for (const [path, text] of this.originals)
      if (text === null) rmSync(path, { force: true })
      else writeFileSync(path, text)
    this.originals.clear()
  }

  /**
   * Play back a recorded session of Claude Code: the same hook events and the same file
   * contents in the same order and rhythm. Long pauses, where Claude was thinking, are cut.
   */
  async replay(items: TraceItem[]) {
    const hooks: Promise<unknown>[] = []
    // Every real session has identifiers of its own.
    const run = randomUUID()
    let last = items[0]?.t ?? 0
    for (const item of items) {
      await this.page.waitForTimeout(Math.min(item.t - last, 1500))
      last = item.t
      if (item.type === "file") {
        const path = join(this.dir, item.path)
        if (!this.originals.has(path))
          this.originals.set(path, existsSync(path) ? readFileSync(path, "utf8") : null)
        if (item.content === null) rmSync(path, { force: true })
        else {
          mkdirSync(dirname(path), { recursive: true })
          writeFileSync(path, item.content)
        }
      } else {
        const payload = JSON.parse(
          JSON.stringify(item.payload).split("$APP").join(JSON.stringify(this.dir).slice(1, -1)),
        ) as object
        const id = (payload as { tool_use_id?: string }).tool_use_id
        hooks.push(
          this.raw({
            session_id: run,
            cwd: this.dir,
            ...payload,
            ...(id ? { tool_use_id: `${id}-${run}` } : {}),
          }),
        )
      }
    }
    await Promise.all(hooks)
  }

  /** Runs the installed hook binary with a payload on stdin. */
  private raw(payload: object) {
    const child = spawn(process.execPath, [join(this.dir, "node_modules/hotpaint/dist/hook.cjs")], {
      cwd: this.dir,
      env: { ...process.env, CLAUDE_PROJECT_DIR: this.dir },
      stdio: ["pipe", "ignore", "ignore"],
    })
    child.stdin.end(JSON.stringify(payload))
    return new Promise<number | null>((resolve) => child.once("close", resolve))
  }

  /** Run the installed hook binary with a synthetic Claude Code payload on stdin. */
  hook({ phase, id, file, tool = "Edit", old }: Payload): Promise<number | null> {
    return this.send(phase, id, tool, {
      file_path: join(this.dir, file),
      ...(old ? { old_string: old } : {}),
    })
  }

  /** Really run a command that changes `file`, between the hooks Claude Code would fire. */
  async shell(command: string, file: string) {
    this.write(file)
    const id = randomUUID()
    await this.send("PreToolUse", id, "Bash", { command })
    const started = performance.now()
    mustRun(this.dir, "sh", ["-c", command])
    await this.send("PostToolUse", id, "Bash", { command }, performance.now() - started)
  }

  /** One hook event of Claude Code, through the installed hook binary. */
  send(phase: Phase | "Stop", id = "", tool = "", input: object = {}, duration?: number) {
    return this.raw({
      session_id: "synthetic",
      cwd: this.dir,
      hook_event_name: phase,
      ...(phase === "Stop" ? {} : { tool_name: tool, tool_use_id: id, tool_input: input }),
      ...(duration === undefined ? {} : { duration_ms: Math.round(duration) }),
    })
  }

  /** Synthetic hook events around a real file change. */
  async edit(file: string, from: string, to: string, over: Partial<Payload> = {}) {
    const call = { id: randomUUID(), file, old: from, ...over }
    await this.hook({ ...call, phase: "PreToolUse" })
    this.write(file, [from, to])
    await this.hook({ ...call, phase: "PostToolUse" })
    return call
  }

  /** The same for a tool that writes the whole file and does not say what it replaced. */
  async rewrite(file: string, ...replacements: [string, string][]) {
    const call = { id: randomUUID(), file, tool: "Write" as const }
    await this.hook({ ...call, phase: "PreToolUse" })
    this.write(file, ...replacements)
    await this.hook({ ...call, phase: "PostToolUse" })
  }

  /** Tells the page that its tab went to the background or came back. */
  turn(state: "hidden" | "visible") {
    return this.page.evaluate((state) => {
      Object.defineProperty(document, "visibilityState", { get: () => state, configurable: true })
      document.dispatchEvent(new Event("visibilitychange"))
    }, state)
  }

  /** The decisions Hotpaint made, one line each. */
  trail(): Promise<string[]> {
    return this.page.evaluate(
      () => document.querySelector<Element & { trail?: string[] }>("hotpaint-overlay")!.trail ?? [],
    )
  }

  samples(): Promise<Sample[]> {
    return this.page.evaluate(() => window.samples)
  }

  /** Wait for a cue to begin and for the overlay to be empty again, then return all frames. */
  async playback(named = true): Promise<Sample[]> {
    await this.page.waitForFunction((named) => {
      const { samples } = window
      const start = samples.findIndex((s) => (named ? s.tag : s.outline))
      if (start < 0) return false
      const tail = samples.slice(start).filter((s) => s.t > samples.at(-1)!.t - 300)
      return (
        samples.at(-1)!.t - samples[start]!.t > 400 &&
        tail.every((s) => !s.outline && !s.pointer && !s.tag && s.proxies === 0)
      )
    }, named)
    return this.samples()
  }

  /** Watch for cues that must not happen. */
  async quiet(duration = 2000) {
    const from = await this.page.evaluate(() => performance.now())
    await this.page.waitForTimeout(duration)
    return (await this.samples()).filter((sample) => sample.t >= from)
  }
}

/**
 * A real element went from one value to another together with its cue: it kept the old value
 * while the pointer was on its way, passed values in between and ended on the new one.
 */
export function travelled(samples: Sample[], read: (sample: Sample) => number | undefined) {
  const values = samples.map(read)
  const first = values.find((value) => value !== undefined)!
  const last = values.findLast((value) => value !== undefined)!
  const cue = samples.find((sample) => sample.tag !== null)?.t ?? -Infinity
  const known = samples.flatMap(({ clock }, i) =>
    values[i] === undefined ? [] : [{ clock, value: values[i] }],
  )
  const leaps = known.slice(1).map(({ clock, value }, i) => {
    const before = known[i]!
    return Math.abs(value - before.value) / framesIn(clock - before.clock)
  })
  return {
    distance: Math.abs(last - first),
    /** No frame showed anything new before the cue was there, nor in its first 150 ms. */
    heldUntilCue: samples.every(
      (sample, i) =>
        sample.t > cue + 150 || values[i] === undefined || Math.abs(values[i] - first) <= 1,
    ),
    /** It never went back towards the old value. */
    oneWay: values.every((value, i) => {
      const earlier = values.slice(0, i).findLast((other) => other !== undefined)
      if (value === undefined || earlier === undefined) return true
      return Math.abs(value - last) <= Math.abs(earlier - last) + 1
    }),
    /** The largest part of the way that was made in one frame. 1 is a jump. */
    leap: Math.max(...leaps) / Math.abs(last - first),
  }
}

/** A cue that carries the name of an agent. */
export const named = (sample: Sample) => sample.tag !== null

/** Number of separate appearances of something. */
export const count = (samples: Sample[], visible: (sample: Sample) => unknown) =>
  samples.filter((sample, i) => visible(sample) && !(i > 0 && visible(samples[i - 1]!))).length

export const center = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })

/**
 * For a moment after a change, webpack serves the build before it, and a page that is opened
 * then gets the change later or never. Turbopack, the default of Next.js 16, waits by itself.
 */
export const rebuilt = () => new Promise((resolve) => setTimeout(resolve, NEXT ? 1500 : 0))

/** Lets a test cut the page off from the bridge with `breakOff`. With `hurry` it gives up sooner. */
export const breakable = (app: Pick<App, "page">) =>
  app.page.addInitScript(() => {
    const open = window.WebSocket
    const later = window.setTimeout.bind(window)
    // The next document is cut off as well.
    const CUT = "test:cut"
    const state = {
      broken: sessionStorage.getItem(CUT) !== null,
      hurry: sessionStorage.getItem(CUT) === "hurry",
      sockets: [] as WebSocket[],
    }
    window.WebSocket = class extends open {
      constructor(url: string | URL, protocols?: string | string[]) {
        const own = String(url).includes("?run=")
        super(own && state.broken ? "ws://127.0.0.1:9/" : url, protocols)
        if (own) state.sockets.push(this)
      }
    }
    window.setTimeout = ((run: () => void, ms = 0) =>
      later(run, state.hurry ? Math.min(ms, 100) : ms)) as typeof window.setTimeout
    window.breakOff = (broken, hurry = false) => {
      state.broken = broken
      state.hurry = hurry
      if (broken) sessionStorage.setItem(CUT, hurry ? "hurry" : "yes")
      else sessionStorage.removeItem(CUT)
      if (broken) for (const socket of state.sockets) socket.close()
    }
  })

export const test = base.extend<{ app: App }, { consumer: { dir: string; server: Server } }>({
  consumer: [
    async ({}, use, info) => {
      const dir = join(WORK, `app ${info.workerIndex}`)
      copyApp(TEMPLATE, dir)
      const server = await hotpaintDev(dir)
      // Compile the routes up front so that no scenario measures a cold build.
      for (const path of [
        "/",
        "/server",
        "/styles",
        "/noise",
        "/twins",
        "/list",
        "/recipes",
        "/restless",
        "/live",
        "/paint",
        "/many",
      ])
        await fetch(server.url + path)
      await use({ dir, server })
      await server.stop()
    },
    { scope: "worker", timeout: 120_000 },
  ],
  app: async ({ consumer, page }, use, info) => {
    const app = new App(consumer.dir, consumer.server, page)
    await use(app)
    if (info.status !== info.expectedStatus) {
      const trail = await app.trail().catch(() => [])
      await info.attach("decisions", { body: trail.join("\n"), contentType: "text/plain" })
    }
    await page.close()
    app.restore()
    await rebuilt()
  },
})
export { expect }
