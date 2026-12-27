import { centerOf } from "./css"
import type { Frame, Rect, Snapshot } from "./types"

const MIN_SCORE = 6
const MIN_MARGIN = 2

export type Pair = { before: Snapshot; after: Snapshot }
type MatchResult = { pairs: Pair[]; removed: Snapshot[]; inserted: Snapshot[] }

export function score(before: Snapshot, after: Snapshot): number {
  if (before.tag !== after.tag) return 0
  const a = centerOf(before.rect)
  const b = centerOf(after.rect)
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

/** A snapshot, the row of like elements it stands in and its place in that row. */
type Seat = { item: Snapshot; lane: string; at: number }

/**
 * The rows an element can be part of: the same tag at the same place inside each of several
 * siblings, such as the title of every card of a list.
 */
function seatsOf(item: Snapshot): Seat[] {
  const parts = [...(item.parentKey === "" ? [] : item.parentKey.split(">")), `:${item.slot}`]
  return parts.flatMap((part, depth) => {
    const match = /^(.*):(\d+)$/.exec(part)
    if (!match) return []
    const lane = [item.tag, ...parts.map((other, i) => (i === depth ? `${match[1]}:*` : other))]
    return [{ item, lane: lane.join(">"), at: Number(match[2]) }]
  })
}

function lanesOf(frame: Frame): Map<string, Snapshot[]> {
  const lanes = new Map<string, Seat[]>()
  for (const item of frame.values())
    for (const seat of seatsOf(item)) lanes.set(seat.lane, [...(lanes.get(seat.lane) ?? []), seat])
  return new Map(
    [...lanes].map(([lane, seats]) => [
      lane,
      seats.sort((a, b) => a.at - b.at).map((seat) => seat.item),
    ]),
  )
}

/**
 * A list without keys keeps its elements and hands the content down the row: an item put in
 * the middle looks like new text in every later element, and a new element at the end. This
 * finds such a row and pairs each element with the one that now shows its content.
 */
function handedDown(before: Frame, after: Frame): Pair[] {
  const pairs = new Map<Snapshot, Snapshot>()
  const taken = new Set<Snapshot>()
  const rows = lanesOf(after)
  for (const [lane, olds] of lanesOf(before)) {
    const news = rows.get(lane)
    if (!news || olds.length < 2 || news.length < 2) continue
    const shared = Math.min(olds.length, news.length)
    const first = olds.findIndex((old, i) => i < shared && news[i]!.text !== old.text)
    if (first < 0) continue
    // Only elements that stayed and got other words are handed-down content.
    if (olds.slice(first, shared).some((old, i) => news[first + i]!.uid !== old.uid)) continue
    const chain = (from: Snapshot[], to: Snapshot[]) => {
      const found: Pair[] = []
      for (let i = first; i < from.length && i + 1 < to.length; i++)
        found.push({ before: from[i]!, after: to[i + 1]! })
      return found
    }
    const whole = (found: Pair[], grew: boolean) =>
      found.length >= (grew ? 1 : 2) &&
      found.every((pair) => pair.before.text !== "" && pair.before.text === pair.after.text)
    const down = chain(olds, news)
    const up = chain(news, olds).map((pair) => ({ before: pair.after, after: pair.before }))
    const found =
      news.length >= olds.length && whole(down, news.length > olds.length)
        ? down
        : olds.length >= news.length && whole(up, olds.length > news.length)
          ? up
          : []
    if (found.some((pair) => pairs.has(pair.before) || taken.has(pair.after))) continue
    for (const pair of found) {
      pairs.set(pair.before, pair.after)
      taken.add(pair.after)
    }
  }
  // A box without words of its own goes where everything inside it went.
  for (let grown = true; grown;) {
    grown = false
    const votes = new Map<string, Set<string>>()
    for (const [old, now] of pairs) {
      if (!old.ancestor || !now.ancestor) continue
      votes.set(old.ancestor, (votes.get(old.ancestor) ?? new Set()).add(now.ancestor))
    }
    for (const [from, to] of votes) {
      const old = before.get(from)
      const now = to.size === 1 ? after.get([...to][0]!) : undefined
      if (!old || !now || old.uid === now.uid || old.tag !== now.tag) continue
      if (pairs.has(old) || taken.has(now)) continue
      pairs.set(old, now)
      taken.add(now)
      grown = true
    }
  }
  return [...pairs].map(([old, now]) => ({ before: old, after: now }))
}

const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/**
 * A page that makes a part of itself anew has as many elements of each kind in the same parent
 * as before. Each of them is the one that stood in the same place, as long as it still covers
 * a part of it. Look-alikes that went further could be any of them.
 */
function remade(olds: Set<Snapshot>, news: Set<Snapshot>): Pair[] {
  const byRow = (items: Set<Snapshot>) => {
    const rows = new Map<string, Snapshot[]>()
    for (const item of items) {
      const row = `${item.parentKey}>${item.tag}`
      rows.set(row, [...(rows.get(row) ?? []), item])
    }
    return rows
  }
  const now = byRow(news)
  return [...byRow(olds)].flatMap(([row, before]) => {
    const after = now.get(row) ?? []
    const isSame = (item: Snapshot, i: number) =>
      after[i]!.slot === item.slot &&
      after[i]!.text === item.text &&
      overlap(item.rect, after[i]!.rect)
    if (before.length !== after.length || !before.every(isSame)) return []
    return before.map((item, i) => ({ before: item, after: after[i]! }))
  })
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

  for (const pair of handedDown(before, after)) take(pair.before, pair.after)

  for (const a of oldLeft) {
    const b = after.get(a.uid)
    if (b && newLeft.has(b) && b.tag === a.tag) take(a, b)
  }

  const oldIds = uniqueIds([...before.values()])
  const newIds = uniqueIds([...after.values()])
  for (const a of oldLeft) {
    if (!a.domId || !oldIds.get(a.domId)) continue
    const b = newIds.get(a.domId)
    if (b && newLeft.has(b) && b.tag === a.tag) take(a, b)
  }

  for (const pair of remade(oldLeft, newLeft)) take(pair.before, pair.after)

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
