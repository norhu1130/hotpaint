import { Player } from "../overlay/queue"
import { Overlay, type Status } from "../overlay/root"
import { PACES } from "../overlay/settings"
import { Connection, type ConnectionState } from "./connection"
import { Observer } from "./observer"
import { readMotion, readSettings, writeMotion, writeSettings } from "./preferences"

// Next.js and the plugin for Vite replace these literal names. They are absent under bare `next dev`.
const PORT = process.env.NEXT_PUBLIC_HOTPAINT_PORT
const RUN = process.env.NEXT_PUBLIC_HOTPAINT_RUN
/** With Vite, the bridge also answers on the dev server, to which the page may connect anyway. */
const LIVE = process.env.NEXT_PUBLIC_HOTPAINT_LIVE as unknown as string[] | undefined

const SINGLETON = Symbol.for("hotpaint")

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
  if (navigator.webdriver && readMotion() === null) return
  await pageReady()
  let settings = readSettings()
  const overlay = new Overlay({
    toggle: () => setMotion(!motion),
    settings,
    change: (chosen) => {
      settings = chosen
      writeSettings(chosen)
      player.pace = PACES[chosen.pace]
    },
  })
  const player = new Player(overlay)
  player.pace = PACES[settings.pace]
  let motion = readMotion() !== "off"
  let observer: Observer | null = null
  let connection: Connection | null = null

  const statusOf = (state: ConnectionState): Status =>
    state === "connected"
      ? "Connected"
      : state === "reconnecting"
        ? "Reconnecting"
        : "Not connected"

  const start = (resumed = false) => {
    overlay.setStatus("Not connected")
    const watcher = new Observer(player, {
      log: (line) => overlay.note(line),
      seen: (seq) => connection?.seen(seq),
      resumed,
      comings: () => settings.comings,
      lost: (count) => overlay.setLost(count, () => watcher.dismissLost()),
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
    const live = (LIVE ?? []).map((address) => address.replace(/^http/, "ws"))
    const addresses = new Set([...live, `ws://127.0.0.1:${PORT}/v1/live`])
    connection = new Connection([...addresses], RUN, {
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
    writeMotion(on)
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
