import { familyOf, type Look, type TargetChange } from "./types"

/** How many looks between the first and the last are played. The newest ones stay. */
const MAX_STEPS = 3
/** More are kept, because not every look is a step of the change that is shown. */
const MAX_KEPT = 12
const PASSED_THROUGH = new Set<string>(["morph", "restyle", "spacing"])

/**
 * A change with the looks that its place had on the way, oldest first. Only what the change is
 * about counts: a look that reads the same as the one before it, or as the last, is no step.
 */
export function withSteps(change: TargetChange, looks: Look[]): TargetChange {
  const names = change.actions.flatMap((action) =>
    action.kind === "style" && PASSED_THROUGH.has(familyOf(action.property))
      ? [action.property]
      : [],
  )
  const hasText = change.actions.some(({ kind }) => kind === "text")
  const read = ({ text, styles }: Look) =>
    JSON.stringify([hasText ? text : "", ...names.map((name) => styles[name])])
  let last = read(change.before)
  const via = looks.filter((look) => {
    const now = read(look)
    const isStep = now !== last
    last = now
    return isStep
  })
  const end = read(change.after)
  while (via.length > 0 && read(via.at(-1)!) === end) via.pop()
  const { via: _, ...rest } = change
  if (via.length === 0) return rest
  return { ...rest, via: via.slice(-MAX_STEPS).map(({ text, styles }) => ({ text, styles })) }
}

/** The looks that elements had while nobody could see them, by uid. */
export class Passed {
  private looks = new Map<string, Look[]>()

  note(frame: Iterable<{ uid: string } & Look>) {
    for (const { uid, text, styles } of frame) {
      const known = this.looks.get(uid) ?? []
      const last = known.at(-1)
      if (last && JSON.stringify(last) === JSON.stringify({ text, styles })) continue
      this.looks.set(uid, [...known, { text, styles }].slice(-MAX_KEPT))
    }
  }

  /** What was noted, once. */
  take(): Map<string, Look[]> {
    const { looks } = this
    this.looks = new Map()
    return looks
  }
}
