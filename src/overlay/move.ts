import { toViewport } from "../runtime/snapshot"
import type { TargetChange } from "../runtime/types"
import { boxFacsimile, maskFor, surfaceOf } from "./facsimile"
import type { Stage } from "./root"
import type { Clock } from "./timing"

export const MOVE_DURATION = 1100

/** Drag a copy of the element from where it was to where it really is now. */
export async function playMove(stage: Stage, target: Element, change: TargetChange, clock: Clock) {
  const from = toViewport(change.before.rect)
  const to = toViewport(change.after.rect)
  const surface = surfaceOf(target, false)
  const proxy = surface ? boxFacsimile(target, change.after.text) : null
  // Same size throughout, aligned on the old center.
  const start = {
    ...to,
    x: from.x + (from.width - to.width) / 2,
    y: from.y + (from.height - to.height) / 2,
  }
  const shift = `translate(${start.x - to.x}px, ${start.y - to.y}px)`
  const old = change.before.styles
  const final = change.after.styles
  if (proxy && surface) {
    proxy.style.transform = shift
    proxy.style.backgroundColor = old.backgroundColor
    proxy.style.color = old.color
    stage.proxies.append(maskFor(to, surface), proxy)
  }

  const middle = (rect: typeof to) => [rect.x + rect.width / 2, rect.y + rect.height / 2] as const
  await stage.cursor.moveTo(...middle(start), 300, clock)
  stage.selection.show(start, true)
  await stage.cursor.press(clock)
  await Promise.all([
    stage.cursor.moveTo(...middle(to), 500, clock),
    stage.selection.moveTo(start, to, 500, clock),
    proxy &&
      clock.animate(
        proxy,
        [
          { transform: shift, backgroundColor: old.backgroundColor, color: old.color },
          { transform: "none", backgroundColor: final.backgroundColor, color: final.color },
        ],
        500,
      ),
  ])
  stage.proxies.replaceChildren()
  await stage.selection.fade(clock)
}
