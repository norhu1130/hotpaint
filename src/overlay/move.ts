import { toViewport } from "../runtime/snapshot"
import type { TargetChange } from "../runtime/types"
import { boxFacsimile, maskFor, surfaceOf } from "./facsimile"
import type { Stage } from "./root"
import { EASE, type Clock } from "./timing"
import type { Travel } from "./travel"

export const MOVE_DURATION = 1100

/**
 * Drag the element from where it was to where it really is now: a copy of it where one can
 * be drawn, and the element itself otherwise.
 */
export async function playMove(
  stage: Stage,
  target: Element,
  change: TargetChange,
  clock: Clock,
  travel?: Travel,
) {
  const from = toViewport(change.before.rect)
  const to = toViewport(change.after.rect)
  const surface = travel ? null : surfaceOf(target, false)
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
    // The line carries the new color of the text. Let it follow the box instead.
    const line = proxy.firstElementChild as HTMLElement | null
    if (line) line.style.color = "inherit"
    stage.proxies.append(maskFor(to, surface), proxy)
  }

  const middle = (rect: typeof to) => [rect.x + rect.width / 2, rect.y + rect.height / 2] as const
  await stage.cursor.moveTo(...middle(start), 300, clock)
  stage.selection.show(start, true)
  await stage.cursor.press(clock)
  await Promise.all([
    travel?.run(clock, 500, EASE),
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
