/** An element of the page with everything inside it. Text is its own, never of what is inside. */
export type Branch = {
  uid: string
  tag: string
  id: string
  classes: string
  text: string
  inside: Branch[]
}

/** More children than this are only paired from both ends. */
const MAX_ROW = 400

type Known = { branch: Branch; signature: string; words: Map<string, number>; size: number }

const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean)

/** How much two bags of words have in common, from 0 to 1. */
function likeness(a: Known, b: Known): number {
  if (a.size + b.size === 0) return 1
  let shared = 0
  for (const [word, count] of a.words) shared += Math.min(count, b.words.get(word) ?? 0)
  return (2 * shared) / (a.size + b.size)
}

/**
 * Finds for each element of one version of a page the element of the other version that takes
 * its place, as a map from uid to uid. The two pages were loaded separately, so nothing but
 * their structure and words can tell.
 */
export function align(before: Branch, after: Branch): Map<string, string> {
  const known = new Map<Branch, Known>()
  const learn = (branch: Branch): Known => {
    const words = new Map<string, number>()
    let size = 0
    let signature = `<${branch.tag}#${branch.id}.${branch.classes}|${branch.text}`
    const add = (word: string, count: number) => {
      words.set(word, (words.get(word) ?? 0) + count)
      size += count
    }
    for (const word of wordsOf(branch.text)) add(word, 1)
    for (const child of branch.inside) {
      const { signature: inner, words: theirs } = learn(child)
      signature += inner
      for (const [word, count] of theirs) add(word, count)
    }
    const entry = { branch, signature: `${signature}>`, words, size }
    known.set(branch, entry)
    return entry
  }
  learn(before)
  learn(after)

  const pairs = new Map<string, string>()
  const taken = new Set<string>()
  const score = (a: Branch, b: Branch): number => {
    if (a.tag !== b.tag) return 0
    const [x, y] = [known.get(a)!, known.get(b)!]
    if (x.signature === y.signature) return 8
    return 1 + 4 * likeness(x, y) + Number(a.classes === b.classes) + Number(a.id === b.id)
  }

  /** Children in the same order, paired so that they have as much in common as possible. */
  const row = (olds: Branch[], news: Branch[]): [Branch, Branch][] => {
    const found: [Branch, Branch][] = []
    const same = (a: Branch, b: Branch) => known.get(a)!.signature === known.get(b)!.signature
    let start = 0
    while (start < olds.length && start < news.length && same(olds[start]!, news[start]!))
      found.push([olds[start]!, news[start++]!])
    let end = 0
    while (
      end < olds.length - start &&
      end < news.length - start &&
      same(olds.at(-1 - end)!, news.at(-1 - end)!)
    )
      found.push([olds.at(-1 - end)!, news.at(-1 - end++)!])
    const a = olds.slice(start, olds.length - end)
    const b = news.slice(start, news.length - end)
    if (a.length === 0 || b.length === 0 || a.length > MAX_ROW || b.length > MAX_ROW) return found

    const scores = a.map((old) => b.map((now) => score(old, now)))
    const best = Array.from({ length: a.length + 1 }, () => new Float64Array(b.length + 1))
    for (let i = a.length - 1; i >= 0; i--)
      for (let j = b.length - 1; j >= 0; j--)
        best[i]![j] = Math.max(
          best[i + 1]![j]!,
          best[i]![j + 1]!,
          scores[i]![j]! > 0 ? scores[i]![j]! + best[i + 1]![j + 1]! : 0,
        )
    for (let i = 0, j = 0; i < a.length && j < b.length;) {
      const value = scores[i]![j]!
      if (value > 0 && best[i]![j] === value + best[i + 1]![j + 1]!) found.push([a[i++]!, b[j++]!])
      else if (best[i]![j] === best[i + 1]![j]) i++
      else j++
    }
    return found
  }

  const walk = (old: Branch, now: Branch) => {
    pairs.set(old.uid, now.uid)
    taken.add(now.uid)
    for (const [a, b] of row(old.inside, now.inside)) walk(a, b)
  }
  walk(before, after)

  // What moved into another container still has its words.
  const loose = (root: Branch, isLoose: (uid: string) => boolean) => {
    const byWords = new Map<string, Branch | null>()
    const visit = (branch: Branch) => {
      if (branch.text !== "" && isLoose(branch.uid)) {
        const key = `${branch.tag}|${branch.text}`
        byWords.set(key, byWords.has(key) ? null : branch)
      }
      branch.inside.forEach(visit)
    }
    visit(root)
    return byWords
  }
  const news = loose(after, (uid) => !taken.has(uid))
  for (const [key, old] of loose(before, (uid) => !pairs.has(uid))) {
    const now = news.get(key)
    if (old && now) pairs.set(old.uid, now.uid)
  }
  return pairs
}
