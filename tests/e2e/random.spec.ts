import { type App, breakable, expect, test } from "./app"
import { NEXT } from "./consumer"

/**
 * Edits in the middle of whatever a person does, in an order that nobody thought of. Each edit
 * has to end in view, as a missed edit, or among those that Hotpaint says it did not locate.
 * One that ends without a word is a defect. `HOTPAINT_SEEDS=100-200` runs others.
 */
const [first, last] = (process.env.HOTPAINT_SEEDS ?? "1-8").split("-").map(Number)

const LIVE = "app/live/page.tsx"
const STYLES = "app/styles/page.tsx"
const CARD = "app/styles/card.module.css"

type Spot = { file: string; now: string; next: (n: number) => string }
const say = (now: string): Spot => ({ file: LIVE, now, next: (n) => `Words number ${n}` })
const spots = (): Spot[] => [
  say("Card title"),
  say("Sized box"),
  say("A line below everything"),
  say("After the panel"),
  say("Last in the panel"),
  say("A paragraph that is long enough to take two lines in a narrow column."),
  say("plain end."),
  { file: LIVE, now: 'background: "#dbeafe"', next: (n) => `background: "#db${100 + n}e"` },
  { file: LIVE, now: "width: 200, height: 40", next: (n) => `width: ${200 + n * 9}, height: 40` },
  { file: STYLES, now: "bg-neutral-900", next: (n) => `bg-[#00${100 + n}f]` },
  { file: CARD, now: "#171717", next: (n) => `#2${100 + n}77` },
]

/** The same numbers for the same seed. */
function dice(seed: number) {
  let state = seed * 0x9e3779b9
  const roll = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
  const pick = <T>(list: readonly T[]): T => list[Math.floor(roll() * list.length)]!
  return { pick, between: (from: number, to: number) => from + Math.floor(roll() * (to - from)) }
}

/** A hidden tab stays hidden through a reload and gets no frames. All decisions are kept. */
const watched = (app: App) =>
  app.page.addInitScript(() => {
    const isHidden = () => sessionStorage.getItem("test:hidden") === "yes"
    Object.defineProperty(document, "visibilityState", {
      get: () => (isHidden() ? "hidden" : "visible"),
    })
    const request = window.requestAnimationFrame.bind(window)
    let held: FrameRequestCallback[] = []
    window.requestAnimationFrame = (run) =>
      isHidden() ? held.push(run) : request((at) => (isHidden() ? void held.push(run) : run(at)))
    window.turnTab = (hidden) => {
      sessionStorage.setItem("test:hidden", hidden ? "yes" : "no")
      document.dispatchEvent(new Event("visibilitychange"))
      if (hidden) return
      for (const run of held) request(run)
      held = []
    }
    const trail: string[] = []
    const push = trail.push.bind(trail)
    trail.push = (...lines) => {
      const known = sessionStorage.getItem("test:trail") ?? ""
      sessionStorage.setItem("test:trail", `${known}${lines.join("\n")}\n`)
      return push(...lines)
    }
    Object.defineProperty(HTMLElement.prototype, "trail", { get: () => trail })
  })

const stored = (app: App) =>
  app.page.evaluate(() => {
    const seen = Object.keys(sessionStorage).find((key) => key.startsWith("hotpaint:seen:"))
    return {
      seen: Number(sessionStorage.getItem(seen ?? "")),
      trail: sessionStorage.getItem("test:trail") ?? "",
    }
  })

const ACTIONS = [
  "edit",
  "edit",
  "edit",
  "edit",
  "edit",
  "pair",
  "pair",
  "hide",
  "hide",
  "show",
  "show",
  "scroll",
  "key",
  "click",
  "resize",
  "reload",
  "cut",
  "mend",
  "go",
  "rest",
  "rest",
] as const

for (let seed = first!; seed <= (last ?? first!); seed++)
  test(`F1 no edit ends without a word, seed ${seed}`, async ({ app }, info) => {
    test.skip(NEXT !== undefined, "moves between pages by the router of the newest Next.js")
    const { pick, between } = dice(seed)
    const { page } = app
    await breakable(app)
    await watched(app)
    await app.open("/live")
    let seq = (await stored(app)).seen
    const all = spots()
    const done: string[] = []
    const made: { seq: number; file: string; here: boolean }[] = []
    let at = "/live"
    let isCut = false
    let isHidden = false
    const turn = async (hidden: boolean) => {
      if (hidden !== isHidden) await page.evaluate((hidden) => window.turnTab(hidden), hidden)
      isHidden = hidden
    }
    const go = async (path: string) => {
      await page.evaluate((path) => window.next!.router.push(path), path)
      for (const edit of made) edit.here = false
      at = path
    }
    const edit = async () => {
      const spot = pick(all)
      const from = spot.now
      spot.now = spot.next(++seq)
      const page = spot.file === LIVE ? "/live" : "/styles"
      made.push({ seq, file: spot.file, here: page === at })
      done.push(`edit ${seq}: ${from} > ${spot.now}`)
      await app.rewrite(spot.file, [from, spot.now])
    }
    const actions: Record<(typeof ACTIONS)[number], () => Promise<unknown>> = {
      edit,
      pair: async () => {
        await edit()
        await edit()
      },
      hide: () => turn(true),
      show: () => turn(false),
      scroll: () => page.evaluate((y) => window.scrollBy(0, y), between(-200, 200)),
      key: () => page.keyboard.press("Shift"),
      click: () => page.mouse.click(between(700, 1200), between(20, 600)),
      resize: () => page.setViewportSize({ width: 1280, height: between(300, 900) }),
      reload: () => page.reload(),
      cut: () => {
        isCut = true
        return page.evaluate(() => window.breakOff(true))
      },
      mend: () => {
        isCut = false
        return page.evaluate(() => window.breakOff(false))
      },
      go: () => go(at === "/live" ? "/styles" : "/live"),
      rest: () => page.waitForTimeout(between(500, 4000)),
    }
    for (let step = 0; step < 14; step++) {
      const action = pick(ACTIONS)
      done.push(action)
      await actions[action]()
      await page.waitForTimeout(between(0, 700))
    }
    if (isCut) await actions.mend()
    await actions.show()
    if (at !== "/live") await go("/live")
    await expect(app.chip).toHaveText("Hotpaint · Connected", { timeout: 20_000 })

    const fates = async () => {
      const { trail } = await stored(app)
      return new Map(
        [...trail.matchAll(/edit (\d+) ends: (\w+)/g)].map(([, seq, fate]) => [Number(seq), fate!]),
      )
    }
    await expect
      .poll(async () => (await fates()).size, { timeout: 9000 })
      .toBe(made.length)
      .catch(() => {})
    await page.waitForTimeout(2000)
    const ends = await fates()
    const told = made.map((edit) => ({ ...edit, end: ends.get(edit.seq) ?? "nothing" }))
    const report = [
      ...done,
      ...told.map(({ seq, end, here }) => `${seq} ${end}${here ? "" : " (page left)"}`),
      (await stored(app)).trail,
    ].join("\n")
    await info.attach("order", { body: report, contentType: "text/plain" })
    const silent = told.filter(
      ({ end, here }) => end === "nothing" || (end === "elsewhere" && here),
    )
    expect(silent).toEqual([])
    // Nor may one be called shown whose cue was never drawn.
    expect(report).not.toContain("a cue was dropped")
    const lost = told.filter(({ end }) => end === "lost").length
    const note = page.getByRole("button", { name: /not located/ })
    if (lost === 0) await expect(note).toBeHidden()
    else await expect(note).toHaveText(`${lost} ${lost === 1 ? "edit" : "edits"} not located ×`)
  })
