import { UserError } from "../cli/project"
import { PageGone, type Chrome, type Tab } from "./chrome"
import type { Reading } from "./compare"
import { develop, film, type Size } from "./film"

const LOAD_TIMEOUT = 90_000
/** Taller pictures are cut. Chrome cannot draw them in one piece. */
const MAX_HEIGHT = 12_000
/** A dev server can reload a page once more while it prepares its packages. */
const ATTEMPTS = 4

export type Review = {
  page: string
  before: Buffer | null
  after: Buffer | null
  /** The animation. Null when nothing can be played. */
  film: Buffer | null
  /** One line for each change, numbered as in the animation. */
  changes: string[]
  /** How many of them the animation has. */
  played: number
  /** Whether both pictures are the same to the last pixel. */
  same: boolean
  /** Places that change by themselves and were left out. */
  restless: number
  /** What went wrong or is worth knowing. */
  notes: string[]
}

type Loaded = { problem: string | null; path: string }

async function load(tab: Tab, url: string): Promise<Loaded> {
  let timer: NodeJS.Timeout | undefined
  const loaded = new Promise<void>((resolve, reject) => {
    const stop = tab.on("Page.loadEventFired", () => {
      stop()
      resolve()
    })
    timer = setTimeout(() => {
      stop()
      reject(new UserError(`${url} did not load within ${LOAD_TIMEOUT / 1000} seconds.`))
    }, LOAD_TIMEOUT)
  })
  loaded.catch(() => {})
  try {
    const { errorText, loaderId } = await tab.send<{ errorText?: string; loaderId?: string }>(
      "Page.navigate",
      { url },
    )
    // Going to a part of the page that is open already loads nothing.
    if (!errorText && !loaderId) await tab.send("Page.reload")
    // What Chrome says of an error status that comes without a page.
    if (errorText === "net::ERR_HTTP_RESPONSE_CODE_FAILURE")
      return { problem: "answers with an error and without a page", path: "" }
    if (errorText) return { problem: `could not be opened: ${errorText}`, path: "" }
    await Promise.race([loaded, tab.gone])
  } finally {
    clearTimeout(timer)
  }
  await tab.run("hotpaintReview.settle()")
  const { status, path, broken } = await tab.run<{ status: number; path: string; broken: boolean }>(
    `({
      status: performance.getEntriesByType("navigation")[0]?.responseStatus ?? 0,
      path: location.pathname + location.search,
      broken: document.querySelector("vite-error-overlay") !== null,
    })`,
  )
  const problem =
    status >= 400 ? `answers with status ${status}` : broken ? "does not compile" : null
  return { problem, path }
}

/** Where a page really is, seen from the address of its version. */
function placeIn(site: string, path: string): string {
  const base = new URL(site).pathname.replace(/\/$/, "")
  if (path === base) return "/"
  return path.startsWith(`${base}/`) ? path.slice(base.length) : path
}

/** Load a page and do something with it, again when it reloads itself in between. */
async function visit<Result>(
  tab: Tab,
  url: string,
  look: (loaded: Loaded) => Promise<Result>,
): Promise<Result> {
  for (let attempt = 1; ; attempt++)
    try {
      return await look(await load(tab, url))
    } catch (error) {
      if (!(error instanceof PageGone) || attempt === ATTEMPTS) throw error
    }
}

async function picture(tab: Tab, { width }: Size): Promise<Buffer> {
  const height = await tab.run<number>(
    // An answer without a page, such as a bare status, has no element at all.
    "Math.max(innerHeight, Math.ceil(document.documentElement?.getBoundingClientRect().height ?? 0))",
  )
  const { data } = await tab.send<{ data: string }>("Page.captureScreenshot", {
    format: "webp",
    quality: 90,
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width, height: Math.min(height, MAX_HEIGHT), scale: 1 },
  })
  return Buffer.from(data, "base64")
}

export type Login = { origin: string; username: string; password: string }

/**
 * Gives a user name and password to the servers they are for, when these ask. In the address
 * they would keep the page from loading anything, because `fetch` refuses such an address.
 */
export async function signIn(tab: Tab, logins: Login[]) {
  if (logins.length === 0) return
  const asked = new Set<string>()
  const answer = (method: string, params: object) =>
    // The page may have given up on the request.
    void tab.send(method, params).catch(() => {})
  tab.on<{ requestId: string }>("Fetch.requestPaused", ({ requestId }) =>
    answer("Fetch.continueRequest", { requestId }),
  )
  tab.on<{ requestId: string; authChallenge: { source?: string; origin: string } }>(
    "Fetch.authRequired",
    ({ requestId, authChallenge: { source, origin } }) => {
      const login = logins.find((known) => known.origin === origin && source !== "Proxy")
      // Asked again, the server did not accept it, and its answer is what there is to see.
      const again = asked.has(requestId)
      asked.add(requestId)
      const { username, password } = login ?? {}
      const authChallengeResponse =
        login && !again
          ? { response: "ProvideCredentials", username, password }
          : { response: "CancelAuth" }
      answer("Fetch.continueWithAuth", { requestId, authChallengeResponse })
    },
  )
  await tab.send("Fetch.enable", { handleAuthRequests: true })
}

/** A tab in which every page gets `script` before its own code. */
export async function openTab(chrome: Chrome, script: string, size: Size): Promise<Tab> {
  const tab = await chrome.open()
  await tab.send("Page.enable")
  await tab.send("Page.setBypassCSP", { enabled: true })
  await tab.send("Emulation.setDeviceMetricsOverride", {
    ...size,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await tab.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-reduced-motion", value: "no-preference" },
      { name: "prefers-color-scheme", value: "light" },
    ],
  })
  // The Hotpaint of the app itself, if there is one, would play on top of this one.
  const source = `if (window === top) { globalThis[Symbol.for("hotpaint")] = true\n${script}\n}`
  await tab.send("Page.addScriptToEvaluateOnNewDocument", { source })
  return tab
}

const twice = async <Result>(run: () => Promise<Result>): Promise<[Result, Result]> => [
  await run(),
  await run(),
]

type Side = { problem: string | null; path: string; picture: Buffer; reading: Reading | null }

/** Compare one page of two running versions, and record how the one becomes the other. */
export async function review(
  { tab, studio }: { tab: Tab; studio: Tab },
  sites: { before: string; after: string },
  page: string,
  size: Size,
): Promise<Review> {
  const look = (site: string) => () =>
    visit(tab, site + page, async ({ problem, path }): Promise<Side> => ({
      problem,
      path,
      picture: await picture(tab, size),
      reading: problem ? null : await tab.run<Reading>("hotpaintReview.read()"),
    }))
  const [firstBefore, before] = await twice(look(sites.before))
  const [firstAfter, after] = await twice(look(sites.after))

  const notes: string[] = []
  if (before.problem) notes.push(`The old version ${before.problem}.`)
  if (after.problem) notes.push(`The new version ${after.problem}.`)
  const asked = new URL(page, "http://localhost")
  const [from, to] = [placeIn(sites.before, before.path), placeIn(sites.after, after.path)]
  if (!before.problem && !after.problem && from !== to)
    notes.push(`The old version leads to ${from}, the new one to ${to}.`)
  else if (!after.problem && to !== asked.pathname + asked.search)
    notes.push(`The page leads to ${to}, which is what is shown here.`)
  const result: Review = {
    page,
    before: before.problem ? null : before.picture,
    after: after.problem ? null : after.picture,
    film: null,
    changes: [],
    played: 0,
    same: before.picture.equals(after.picture),
    restless: 0,
    notes,
  }
  if (!firstBefore.reading || !before.reading || !firstAfter.reading || !after.reading)
    return result

  const input = JSON.stringify([[firstBefore.reading, before.reading], firstAfter.reading])
  return visit(tab, sites.after + page, async () => {
    const { words, played, restless } = await tab.run<{
      words: string[]
      played: number
      restless: number
    }>(`hotpaintReview.prepare(...${input})`)
    if (played === 0) return { ...result, restless }
    const {
      shots,
      result: start,
      end,
    } = await film(tab, () => tab.run<number>("hotpaintReview.play()"))
    return {
      ...result,
      changes: words,
      played,
      restless,
      film: await develop(studio, { shots, start, end }, size),
    }
  })
}
