import type { Rect } from "../runtime/types"
import { Cursor } from "./cursor"
import { Selection } from "./selection"

export type Status = "Connected" | "DOM only" | "Paused" | "Reconnecting"

const INSET = 16

const CSS = `
:host {
  all: initial !important;
  position: fixed !important;
  inset: 0 !important;
  pointer-events: none !important;
  z-index: 2147483647 !important;
  color-scheme: light !important;
}
* { box-sizing: border-box; }
.layer { position: absolute; inset: 0; overflow: hidden; }
/* The outer layer clips to the window. One that is moved must not clip as well. */
.layer .layer { overflow: visible; }
.proxy, .mask { position: absolute; overflow: hidden; }
.line { position: absolute; white-space: pre; }
.block { position: absolute; left: 0; top: 0; }
.piece { display: flex; flex-direction: column; justify-content: center; }
.caret { position: absolute; width: 2px; background: #2563EB; }
.marked { background: rgba(37, 99, 235, .24); }
.rest { visibility: hidden; }
.selection { position: absolute; border: 1.5px solid #2563EB; border-radius: 2px; display: none; }
.selection[data-fill] { background: rgba(37, 99, 235, .12); }
.selection[data-dashed] { border-style: dashed; }
.band { position: absolute; background: rgba(37, 99, 235, .24); }
.ghost { position: absolute; border: 1px solid #2563EB; border-radius: 2px; }
.scan { position: absolute; width: 2px; background: #2563EB; }
.trail { position: absolute; background: rgba(37, 99, 235, .12); }
.frame { position: absolute; inset: 0; border: 2px solid #2563EB; }
.note { margin-left: 6px; font-weight: 500; }
.swatch { display: inline-block; width: 8px; height: 8px; margin: 0 2px; border-radius: 50%;
  border: 1px solid rgba(23, 23, 23, .3); vertical-align: -1px; }
.handle { position: absolute; width: 5px; height: 5px; background: #fff; border: 1px solid #2563EB; }
.handle:nth-child(1) { left: -3px; top: -3px; }
.handle:nth-child(2) { right: -3px; top: -3px; }
.handle:nth-child(3) { left: -3px; bottom: -3px; }
.handle:nth-child(4) { right: -3px; bottom: -3px; }
.pointer { position: absolute; left: 0; top: 0; width: 22px; height: 26px; display: none;
  filter: drop-shadow(0 1px 2px rgba(23, 23, 23, .3)); }
.tag { position: absolute; left: 0; top: 0; display: none; padding: 3px 7px; border-radius: 6px;
  background: #FFE3DA; color: #171717; font: 600 11px/14px system-ui, sans-serif; white-space: nowrap; }
.chip { position: absolute; right: ${INSET}px; bottom: ${INSET}px; pointer-events: auto;
  display: flex; align-items: center; gap: 7px; margin: 0; padding: 6px 10px; cursor: pointer;
  border: 1px solid #DEDDD8; border-radius: 8px; background: #FAFAF8; color: #171717;
  font: 500 12px/16px system-ui, sans-serif; }
.chip:hover { background: #F1F0EC; }
.chip:focus-visible { outline: 2px solid #2563EB; outline-offset: 2px; }
.dot { width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid #77756E; }
.chip[data-status="Connected"] .dot { background: #FF5C35; border-color: #FF5C35; }
.chip[data-status="DOM only"] .dot { background: #77756E; }
`

/** Everything drawn for one target. Targets of the same edit each get their own. */
export class Stage {
  readonly proxies = document.createElement("div")
  /** Bands, ghost outlines and scan lines. Drawn with the selection, above the proxies. */
  readonly guides = document.createElement("div")
  readonly selection: Selection
  readonly cursor: Cursor
  /** Everything that has to go along when the target is moved. */
  readonly layers: HTMLElement[]

  constructor(
    parents: { proxies: HTMLElement; selections: HTMLElement; pointers: HTMLElement },
    named: boolean,
  ) {
    const outline = this.guides
    const pointer = document.createElement("div")
    this.layers = [this.proxies, outline, pointer]
    for (const layer of this.layers) layer.className = "layer"
    parents.proxies.append(this.proxies)
    parents.selections.append(outline)
    parents.pointers.append(pointer)
    this.selection = new Selection(outline)
    this.cursor = new Cursor(pointer, named)
  }

  remove() {
    for (const layer of this.layers) layer.remove()
  }
}

/** The single host element and its layers. Visuals are inert; only the chip takes input. */
const TRAIL = 60

export class Overlay {
  private host = document.createElement("hotpaint-overlay")
  private chip = document.createElement("button")
  private status = document.createElement("span")
  /** Old text of edits that are still waiting for their turn. */
  readonly holds = document.createElement("div")
  private layers = {
    proxies: document.createElement("div"),
    selections: document.createElement("div"),
    pointers: document.createElement("div"),
  }

  constructor(onToggle: () => void) {
    const shadow = this.host.attachShadow({ mode: "open" })
    // Constructed stylesheets keep working under a strict style-src policy.
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(CSS)
    shadow.adoptedStyleSheets = [sheet]

    const layer = (element: HTMLElement) => {
      element.className = "layer"
      element.setAttribute("aria-hidden", "true")
      shadow.append(element)
    }
    layer(this.holds)
    layer(this.layers.proxies)
    layer(this.layers.selections)
    layer(this.layers.pointers)

    const dot = document.createElement("span")
    dot.className = "dot"
    this.chip.className = "chip"
    this.chip.type = "button"
    this.chip.append(dot, this.status)
    this.chip.addEventListener("click", onToggle)
    shadow.append(this.chip)
    this.ensureMounted()
    window.addEventListener("resize", () => this.placeChip(), { passive: true })
  }

  /** React may replace the document after a hydration error, which would drop the host. */
  ensureMounted() {
    if (!this.host.isConnected) document.documentElement.append(this.host)
  }

  /**
   * One line per decision, newest last. It answers why a cue did or did not appear, stays
   * in the page and is read from the chip or as `document.querySelector("hotpaint-overlay").trail`.
   */
  note(line: string) {
    const host = this.host as HTMLElement & { trail?: string[] }
    const trail = (host.trail ??= [])
    trail.push(`${new Date().toTimeString().slice(0, 8)} ${line}`)
    if (trail.length > TRAIL) trail.shift()
    this.chip.title = trail.slice(-8).join("\n")
  }

  setStatus(status: Status) {
    this.ensureMounted()
    this.status.textContent = `Hotpaint · ${status}`
    this.chip.dataset.status = status
    this.chip.setAttribute("aria-pressed", String(status !== "Paused"))
    this.chip.setAttribute("aria-label", `Hotpaint motion. ${status}`)
    this.placeChip()
  }

  /** Stack above anything the app or Next.js already keeps in this corner. */
  private placeChip() {
    this.chip.style.bottom = `${INSET}px`
    for (let attempt = 0; attempt < 4; attempt++) {
      const box = this.chip.getBoundingClientRect()
      const blocker = [
        [box.left + 2, box.top + 2],
        [box.right - 2, box.bottom - 2],
        [box.left + box.width / 2, box.top + box.height / 2],
      ]
        .flatMap(([x, y]) => document.elementsFromPoint(x!, y!))
        .find((element) => element !== this.host && isFloating(element))
      if (!blocker) return
      const top = blocker.getBoundingClientRect().top
      const bottom = window.innerHeight - top + 8
      if (bottom > window.innerHeight / 2) break
      this.chip.style.bottom = `${bottom}px`
    }
  }

  /** `named` adds the name tag. One tag is enough for several pointers of one edit. */
  stage(named: boolean): Stage {
    this.ensureMounted()
    return new Stage(this.layers, named)
  }

  clear() {
    for (const layer of [this.holds, ...Object.values(this.layers)]) layer.replaceChildren()
  }
}

function isFloating(element: Element): boolean {
  const box = element.getBoundingClientRect()
  if (box.width > window.innerWidth / 2 || box.height > window.innerHeight / 2) return false
  for (let node: Element | null = element; node; node = node.parentElement) {
    const { position } = getComputedStyle(node)
    if (position === "fixed" || position === "sticky") return true
  }
  return false
}

export function place(element: HTMLElement, rect: Rect) {
  element.style.left = `${rect.x}px`
  element.style.top = `${rect.y}px`
  element.style.width = `${rect.width}px`
  element.style.height = `${rect.height}px`
}
