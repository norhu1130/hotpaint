import { Player } from "../overlay/queue"
import { Overlay, type Status } from "../overlay/root"
import { Connection, type ConnectionState } from "./connection"
import { Observer } from "./observer"

// Next.js and the plugin for Vite replace these literal names. They are absent under bare `next dev`.
const PORT = process.env.NEXT_PUBLIC_HOTPAINT_PORT
const RUN = process.env.NEXT_PUBLIC_HOTPAINT_RUN

const STORAGE_KEY = "hotpaint:motion"
const SINGLETON = Symbol.for("hotpaint")

function readPreference(): "on" | "off" | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    return value === "on" || value === "off" ? value : null
  } catch {
    return null
  }
}

function writePreference(on: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, on ? "on" : "off")
  } catch {
    // Storage can be blocked. The choice then lasts for this page only.
  }
}

/** Hydration must finish first: React owns everything under <html> until then. */
async function pageReady() {
  if (document.readyState !== "complete")
    await new Promise((resolve) => window.addEventListener("load", resolve, { once: true }))
  await new Promise<void>((resolve) => {
    if ("requestIdleCallback" in window) requestIdleCallback(() => resolve(), { timeout: 1000 })
    else setTimeout(resolve, 200)
  })
  for (let frame = 0; frame < 2; frame++)
    await new Promise((resolve) => requestAnimationFrame(resolve))
}

async function main() {
  // An agent or a test that looks at the page must see it as it is. A cue keeps the old look
  // for a moment, which would tell them that the edit did not work.
  if (navigator.webdriver && readPreference() === null) return
  await pageReady()
  const overlay = new Overlay(() => setMotion(!motion))
  const player = new Player(overlay)
  let motion = readPreference() !== "off"
  let observer: Observer | null = null
  let connection: Connection | null = null

  const statusOf = (state: ConnectionState): Status =>
    state === "connected" ? "Connected" : state === "reconnecting" ? "Reconnecting" : "DOM only"

  const start = (resumed = false) => {
    overlay.setStatus("DOM only")
    const watcher = new Observer(player, {
      log: (line) => overlay.note(line),
      seen: (seq) => connection?.seen(seq),
      resumed,
      offer: (offer) =>
        overlay.setMissed(offer, {
          next: () => void watcher.showMissed(),
          all: () => void watcher.tour.start(),
          stop: () => watcher.stopTour(),
          dismiss: () => watcher.dismissMissed(),
        }),
    })
    observer = watcher
    watcher.start()
    if (!PORT || !RUN) return overlay.note("no bridge: start the app with `hotpaint dev`")
    connection = new Connection(PORT, RUN, {
      state(state) {
        overlay.setStatus(statusOf(state))
        overlay.note(`bridge ${state}`)
        if (state === "connected") watcher.connected = true
        else watcher.disconnect()
      },
      salt: (salt) => watcher.meet(salt),
      change: (notice, replayed) => watcher.notice(notice, replayed),
      owner: (seq, owner) => watcher.owner(seq, owner),
    })
  }
  const stop = () => {
    connection?.close()
    observer?.dispose()
    connection = null
    observer = null
    player.cancel()
    overlay.setStatus("Paused")
  }
  const setMotion = (on: boolean) => {
    motion = on
    writePreference(on)
    if (on) start(true)
    else stop()
  }

  if (motion) start()
  else stop()
}

const scope = globalThis as unknown as Record<symbol, boolean | undefined>
if (typeof window !== "undefined" && !scope[SINGLETON]) {
  scope[SINGLETON] = true
  main().catch((error: unknown) => console.warn("[hotpaint] disabled:", error))
}
