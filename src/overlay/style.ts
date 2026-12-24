import { toViewport } from "../runtime/snapshot"
import { MORPH_NAMES, type TargetChange } from "../runtime/types"
import { boxFacsimile, isOpaque, maskFor, measureText, surfaceOf } from "./facsimile"
import { playLive, playSweep } from "./recipes"
import type { Stage } from "./root"
import { ACT, EASE_BOTH, REACH, type Clock } from "./timing"
import type { Travel } from "./travel"

export const STYLE_DURATION = 800

/** Preview a paint or size change on top of the already updated element. */
export async function playStyle(
  stage: Stage,
  target: Element,
  change: TargetChange,
  clock: Clock,
  travel?: Travel,
) {
  // No copy shows this change, so the element itself does.
  if (travel) return playLive(stage, target, change, clock, travel)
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
  // Every changed value that was measured on both sides travels together.
  const morphed = MORPH_NAMES.filter(
    (name) => changed.has(name) && before.styles[name] && after.styles[name],
  )
  const frames = [before, after].map(({ styles }) => ({
    backgroundColor: styles.backgroundColor,
    color: styles.color,
    ...Object.fromEntries(morphed.map((name) => [name, styles[name]])),
  }))
  const flat = morphed.every((name) => name === "color" || name === "backgroundColor")
  const covers = isOpaque(before.styles.backgroundColor) && isOpaque(after.styles.backgroundColor)
  const surface = surfaceOf(target, false)
  const proxy = !resized && surface ? boxFacsimile(target, after.text) : null
  // Without a copy there is no old look to show. Say where the change is and nothing more.
  if (!proxy && !resized) return playSweep(stage, target, clock)
  if (proxy && surface) {
    if (!covers || !flat) stage.proxies.append(maskFor(to, surface))
    Object.assign(proxy.style, frames[0])
    // The line carries its own computed color. Let it follow the box instead.
    const line = proxy.firstElementChild as HTMLElement | null
    if (line) line.style.color = "inherit"
    stage.proxies.append(proxy)
  }

  // A block can be much wider than its text. Point at what people look at.
  const focus = measureText(target)?.glyphs ?? to
  const x = focus.x + focus.width * 0.75
  const y = focus.y + focus.height * 0.7
  await Promise.all([stage.cursor.moveTo(x, y, REACH, clock), clock.wait(REACH)])
  stage.selection.show(resized ? from : to)
  await Promise.all([
    clock.wait(ACT),
    resized && stage.selection.moveTo(from, to, ACT, clock),
    proxy && clock.animate(proxy, frames, ACT, EASE_BOTH),
  ])
  stage.proxies.replaceChildren()
  await stage.selection.fade(clock)
}
