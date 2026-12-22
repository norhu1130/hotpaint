import type { Rect } from "../runtime/types"
import { place } from "./root"
import type { Clock } from "./timing"

const GAP = 3

const around = (rect: Rect): Rect => ({
  x: rect.x - GAP,
  y: rect.y - GAP,
  width: rect.width + GAP * 2,
  height: rect.height + GAP * 2,
})

const frame = (rect: Rect): Keyframe => ({
  left: `${rect.x}px`,
  top: `${rect.y}px`,
  width: `${rect.width}px`,
  height: `${rect.height}px`,
})

export class Selection {
  private box = document.createElement("div")

  constructor(layer: HTMLElement) {
    this.box.className = "selection"
    for (let i = 0; i < 4; i++) {
      const handle = document.createElement("div")
      handle.className = "handle"
      this.box.append(handle)
    }
    layer.append(this.box)
  }

  /** The outline itself, for recipes that animate it in their own way. */
  get element(): HTMLElement {
    return this.box
  }

  show(rect: Rect, fill = false, dashed = false) {
    this.stop()
    this.box.toggleAttribute("data-fill", fill)
    this.box.toggleAttribute("data-dashed", dashed)
    place(this.box, around(rect))
    this.box.style.display = "block"
  }

  /** One soft pulse for a target that is likely but not confirmed. */
  suggest(rect: Rect) {
    this.show(rect)
    this.box.animate([{ opacity: 0 }, { opacity: 0.75, offset: 0.4 }, { opacity: 0.45 }], {
      duration: 500,
      fill: "forwards",
    })
  }

  async moveTo(from: Rect, to: Rect, duration: number, clock: Clock, easing?: string) {
    this.show(from)
    place(this.box, around(to))
    await clock.animate(this.box, [frame(around(from)), frame(around(to))], duration, easing)
  }

  async fade(clock: Clock, duration = 150) {
    await clock.animate(this.box, [{ opacity: 1 }, { opacity: 0 }], duration, "ease-out")
  }

  private stop() {
    for (const animation of this.box.getAnimations()) animation.cancel()
  }
}
