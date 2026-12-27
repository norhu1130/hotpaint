import { colorOf, nameOf } from "../shared/agents"
import { EASE_BOTH, EASE, type Clock } from "./timing"

const WIDTH = 22
const HEIGHT = 26
const TIP = 2
const TAG_OFFSET = 12
const EDGE = 4

const SVG_NS = "http://www.w3.org/2000/svg"

/** The collaborator pointer and its name tag. */
export class Cursor {
  private pointer = document.createElement("div")
  private tag = document.createElement("div")
  private remark = document.createElement("span")
  private at: { x: number; y: number } | null = null

  constructor(
    layer: HTMLElement,
    /** The agent whose color the pointer has. */
    agent: string | null,
    /** One tag is enough for several pointers of one edit. */
    private named: boolean,
  ) {
    const color = colorOf(agent ?? "claude")
    this.pointer.className = "pointer"
    const svg = document.createElementNS(SVG_NS, "svg")
    svg.setAttribute("width", String(WIDTH))
    svg.setAttribute("height", String(HEIGHT))
    svg.setAttribute("viewBox", `0 0 ${WIDTH} ${HEIGHT}`)
    const path = document.createElementNS(SVG_NS, "path")
    path.setAttribute("d", "M2 2 L19.5 12.6 L11.6 14.5 L7.4 23 Z")
    path.setAttribute("fill", color)
    path.setAttribute("stroke", "#fff")
    path.setAttribute("stroke-width", "1.5")
    path.setAttribute("stroke-linejoin", "round")
    svg.append(path)
    this.pointer.append(svg)
    this.tag.className = "tag"
    this.tag.textContent = agent !== null && named ? nameOf(agent) : ""
    this.tag.style.background = `color-mix(in srgb, ${color} 18%, #fff)`
    this.remark.className = "note"
    this.tag.append(this.remark)
    layer.append(this.pointer, this.tag)
  }

  /** Glide to a point. The first appearance starts a short distance away. */
  async moveTo(x: number, y: number, duration: number, clock: Clock, easing = EASE) {
    const start = this.at ?? {
      x: x + (x > window.innerWidth / 2 ? -90 : 90),
      y: y + (y > window.innerHeight / 2 ? -70 : 70),
    }
    const entering = this.at === null
    this.at = { x, y }
    this.pointer.style.display = "block"
    if (this.named) this.tag.style.display = "block"
    const opacity = entering ? [0, 1] : [1, 1]
    await Promise.all(
      (
        [
          [this.pointer, pointerTransform],
          [this.tag, (px: number, py: number) => this.tagTransform(px, py)],
        ] as const
      ).map(([element, transform]) =>
        clock.animate(
          element,
          [
            { transform: transform(start.x, start.y), opacity: opacity[0] },
            { transform: transform(x, y), opacity: opacity[1] },
          ],
          duration,
          easing,
        ),
      ),
    )
  }

  async press(clock: Clock) {
    const svg = this.pointer.firstElementChild!
    await clock.animate(
      svg,
      [{ transform: "scale(1)" }, { transform: "scale(.86)" }, { transform: "scale(1)" }],
      150,
      EASE_BOTH,
    )
  }

  /** What changed, next to the name: words and color swatches. */
  note(parts: (string | { color: string })[] | null) {
    this.remark.replaceChildren(
      ...(parts ?? []).map((part) => {
        if (typeof part === "string") return part
        const swatch = document.createElement("span")
        swatch.className = "swatch"
        swatch.style.background = part.color
        return swatch
      }),
    )
  }

  /** Name tag without a pointer, for stationary cues. */
  label(x: number, y: number) {
    if (!this.named) return
    this.tag.style.display = "block"
    const box = this.tag.getBoundingClientRect()
    const top = y - box.height - 5
    this.tag.style.transform = `translate(${clamp(x, window.innerWidth - box.width)}px, ${clamp(top, window.innerHeight - box.height)}px)`
  }

  private tagTransform(x: number, y: number) {
    const { width, height } = this.tag.getBoundingClientRect()
    let left = x + TAG_OFFSET
    let top = y + HEIGHT - TIP
    if (left + width > window.innerWidth - EDGE) left = x - TAG_OFFSET - width
    if (top + height > window.innerHeight - EDGE) top = y - TAG_OFFSET - height
    return `translate(${clamp(left, window.innerWidth - width)}px, ${clamp(top, window.innerHeight - height)}px)`
  }
}

const pointerTransform = (x: number, y: number) =>
  `translate(${clamp(x - TIP, window.innerWidth - WIDTH, 0)}px, ${clamp(y - TIP, window.innerHeight - HEIGHT, 0)}px)`

const clamp = (value: number, max: number, edge = EDGE) =>
  Math.max(edge, Math.min(value, max - edge))
