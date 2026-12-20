import { toViewport } from "../runtime/snapshot"
import type { TargetChange } from "../runtime/types"
import { boxFacsimile, isOpaque, maskFor, measureText, surfaceOf } from "./facsimile"
import type { Stage } from "./root"
import type { Clock } from "./timing"

export const STYLE_DURATION = 800

/** Preview a color, font or size change on top of the already updated element. */
export async function playStyle(stage: Stage, target: Element, change: TargetChange, clock: Clock) {
  const from = toViewport(change.before.rect)
  const to = toViewport(change.after.rect)
  const changed = new Set(
    change.actions.flatMap((action) => (action.kind === "style" ? [action.property] : [])),
  )
  const resized =
    Math.abs(from.width - to.width) >= 1 ||
    Math.abs(from.height - to.height) >= 1 ||
    changed.has("fontSize")

  const { before, after } = change
  const frames = [before, after].map(({ styles }) => ({
    backgroundColor: styles.backgroundColor,
    color: styles.color,
    ...(changed.has("borderRadius") ? { borderRadius: styles.borderRadius } : {}),
  }))
  const covers = isOpaque(before.styles.backgroundColor) && isOpaque(after.styles.backgroundColor)
  const surface = surfaceOf(target, false)
  const proxy = !resized && surface ? boxFacsimile(target, after.text) : null
  if (proxy && surface) {
    if (!covers || changed.has("borderRadius")) stage.proxies.append(maskFor(to, surface))
    Object.assign(proxy.style, frames[0])
    // The line carries its own computed color. Let it follow the box instead.
    ;(proxy.firstElementChild as HTMLElement).style.color = "inherit"
    stage.proxies.append(proxy)
  }

  // A block can be much wider than its text. Point at what people look at.
  const focus = measureText(target)?.glyphs ?? to
  const x = focus.x + focus.width * 0.75
  const y = focus.y + focus.height * 0.7
  await Promise.all([stage.cursor.moveTo(x, y, 250, clock), clock.wait(250)])
  stage.selection.show(resized ? from : to)
  await Promise.all([
    clock.wait(400),
    resized && stage.selection.moveTo(from, to, 400, clock),
    proxy && clock.animate(proxy, frames, 400, "ease-in-out"),
  ])
  stage.proxies.replaceChildren()
  await stage.selection.fade(clock)
}
