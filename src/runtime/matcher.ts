import type { Frame, Rect, Snapshot } from "./types"

export const MIN_SCORE = 6
export const MIN_MARGIN = 2

export type Pair = { before: Snapshot; after: Snapshot }
export type MatchResult = { pairs: Pair[]; removed: Snapshot[]; inserted: Snapshot[] }

const center = (rect: Rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })

export function score(before: Snapshot, after: Snapshot): number {
  if (before.tag !== after.tag) return 0
  const a = center(before.rect)
  const b = center(after.rect)
  return (
    (before.parentKey === after.parentKey ? 4 : 0) +
    (before.text !== "" && before.text === after.text ? 4 : 0) +
    (before.neighbors === after.neighbors ? 2 : 0) +
    (before.slot === after.slot ? 1 : 0) +
    (Math.hypot(a.x - b.x, a.y - b.y) <= 24 ? 1 : 0)
  )
}

/** Same label in the same place: nothing a user can see tells these apart. */
const lookAlike = (a: Snapshot, b: Snapshot) =>
  a !== b &&
  a.tag === b.tag &&
  a.text === b.text &&
  a.parentKey === b.parentKey &&
  !a.domId &&
  !b.domId

const uniqueIds = (items: Snapshot[]) => {
  const ids = new Map<string, Snapshot | null>()
  for (const item of items) if (item.domId) ids.set(item.domId, ids.has(item.domId) ? null : item)
  return ids
}

/** One-to-one matching. Uncertain elements stay unmatched instead of being guessed. */
export function matchFrames(before: Frame, after: Frame): MatchResult {
  const pairs: Pair[] = []
  const oldLeft = new Set(before.values())
  const newLeft = new Set(after.values())
  const take = (a: Snapshot, b: Snapshot) => {
    pairs.push({ before: a, after: b })
    oldLeft.delete(a)
    newLeft.delete(b)
  }

  for (const a of before.values()) {
    const b = after.get(a.uid)
    if (b && b.tag === a.tag) take(a, b)
  }

  const oldIds = uniqueIds([...before.values()])
  const newIds = uniqueIds([...after.values()])
  for (const a of [...oldLeft]) {
    if (!a.domId || !oldIds.get(a.domId)) continue
    const b = newIds.get(a.domId)
    if (b && newLeft.has(b) && b.tag === a.tag) take(a, b)
  }

  const olds = [...oldLeft]
  const news = [...newLeft]
  const ambiguous = new Set<Snapshot>()
  for (const group of [olds, news])
    for (const item of group) if (group.some((other) => lookAlike(item, other))) ambiguous.add(item)

  const table = olds.map((a) => news.map((b) => score(a, b)))
  const runnerUp = (values: number[], skip: number) =>
    values.reduce((best, value, index) => (index === skip ? best : Math.max(best, value)), 0)
  olds.forEach((a, i) => {
    const row = table[i]!
    news.forEach((b, j) => {
      const value = row[j]!
      if (value < MIN_SCORE || ambiguous.has(a) || ambiguous.has(b)) return
      if (value - runnerUp(row, j) < MIN_MARGIN) return
      if (
        value -
          runnerUp(
            table.map((line) => line[j]!),
            i,
          ) <
        MIN_MARGIN
      )
        return
      take(a, b)
    })
  })

  return { pairs, removed: [...oldLeft], inserted: [...newLeft] }
}
