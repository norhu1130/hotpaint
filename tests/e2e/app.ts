import { test as base, expect, type Page } from "@playwright/test"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { copyApp, hotpaintDev, mustRun, TEMPLATE, WORK, type Server } from "./consumer"

type Box = { x: number; y: number; width: number; height: number }
export type Sample = {
  t: number
  h1: string | null
  outline: Box | null
  pointer: Box | null
  tag: string | null
  proxies: number
  proxy: Box | null
  proxyText: string
  proxyColor: string | null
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

/** Reads the overlay once per frame. It observes only and never triggers anything. */
function record() {
  const samples: Sample[] = []
  Object.assign(window, { samples })
  const boxOf = (element: Element | null | undefined) => {
    if (!element || getComputedStyle(element).display === "none") return null
    const { x, y, width, height } = element.getBoundingClientRect()
    return { x, y, width, height }
  }
  const read = () => {
    const root = document.querySelector("hotpaint-overlay")?.shadowRoot
    const proxy = root?.querySelector(".proxy")
    const tag = root?.querySelector(".tag")
    const mark = root?.querySelector<HTMLElement>(".marked")
    const mask = mark?.closest<HTMLElement>(".mask")
    samples.push({
      t: performance.now(),
      h1: document.querySelector("h1")?.textContent ?? null,
      outline: boxOf(root?.querySelector(".selection")),
      pointer: boxOf(root?.querySelector(".pointer")),
      tag: boxOf(tag) ? tag!.textContent : null,
      proxies: root?.querySelectorAll(".proxy, .mask").length ?? 0,
      proxy: boxOf(proxy),
      proxyText: root?.querySelector(".line span:first-child")?.textContent ?? "",
      proxyColor: proxy ? getComputedStyle(proxy).backgroundColor : null,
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
    })
    requestAnimationFrame(read)
  }
  read()
}

export class App {
  private originals = new Map<string, string | null>()
  constructor(
    readonly dir: string,
    readonly server: Server,
    readonly page: Page,
  ) {}

  async open(path = "/") {
    await this.page.addInitScript(record)
    await this.page.goto(this.server.url + path)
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
    const child = spawn(process.execPath, [join(this.dir, "node_modules/hotpaint/dist/hook.cjs")], {
      cwd: this.dir,
      env: { ...process.env, CLAUDE_PROJECT_DIR: this.dir },
      stdio: ["pipe", "ignore", "ignore"],
    })
    child.stdin.end(
      JSON.stringify({
        session_id: "synthetic",
        cwd: this.dir,
        hook_event_name: phase,
        ...(phase === "Stop" ? {} : { tool_name: tool, tool_use_id: id, tool_input: input }),
        ...(duration === undefined ? {} : { duration_ms: Math.round(duration) }),
      }),
    )
    return new Promise<number | null>((resolve) => child.once("close", resolve))
  }

  /** Synthetic hook events around a real file change. */
  async edit(file: string, from: string, to: string, over: Partial<Payload> = {}) {
    const call = { id: randomUUID(), file, old: from, ...over }
    await this.hook({ ...call, phase: "PreToolUse" })
    this.write(file, [from, to])
    await this.hook({ ...call, phase: "PostToolUse" })
    return call
  }

  /** The decisions Hotpaint made, one line each. */
  trail(): Promise<string[]> {
    return this.page.evaluate(
      () =>
        (document.querySelector("hotpaint-overlay") as unknown as { trail?: string[] }).trail ?? [],
    )
  }

  samples(): Promise<Sample[]> {
    return this.page.evaluate(() => (window as unknown as { samples: Sample[] }).samples)
  }

  /** Wait for a cue to begin and for the overlay to be empty again, then return all frames. */
  async playback(named = true): Promise<Sample[]> {
    await this.page.waitForFunction((named) => {
      const { samples } = window as unknown as { samples: Sample[] }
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

/** Number of separate appearances of something. */
export const count = (samples: Sample[], visible: (sample: Sample) => unknown) =>
  samples.filter((sample, i) => visible(sample) && !(i > 0 && visible(samples[i - 1]!))).length

export const center = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })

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
      ])
        await fetch(server.url + path)
      await use({ dir, server })
      await server.stop()
    },
    { scope: "worker", timeout: 120_000 },
  ],
  app: async ({ consumer, page }, use) => {
    const app = new App(consumer.dir, consumer.server, page)
    await use(app)
    await page.close()
    app.restore()
  },
})
export { expect }
