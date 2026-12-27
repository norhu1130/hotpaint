import { MAX_TOKENS, textToken, wordToken } from "../shared/protocol"

const MAX_TEXT = 300

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  middot: "·",
  copy: "©",
}

/** Text between tags as the page shows it. */
const decode = (text: string) =>
  text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, decimal, hex, name) => {
    if (name) return ENTITIES[name] ?? all
    const code = decimal ? Number(decimal) : Number.parseInt(hex, 16)
    return code <= 0x10ffff ? String.fromCodePoint(code) : all
  })

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r" }

/** The value of a string literal. */
const unescape = (text: string) =>
  text.replace(/\\(?:u([\da-f]{4})|u\{([\da-f]{1,6})\}|(.))/gis, (all, unit, point, char) => {
    if (unit) return String.fromCharCode(Number.parseInt(unit, 16))
    if (!point) return ESCAPES[char] ?? char
    const code = Number.parseInt(point, 16)
    return code <= 0x10ffff ? String.fromCodePoint(code) : all
  })

/** Lines of an article without the marks of headings, lists, quotes and emphasis. */
const proseOf = (source: string) =>
  source.split(/\n/).map((line) =>
    line
      .replace(/^\s*(#{1,6}|[-*+>]|\d+[.)])\s+/, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|[*_`])(\S(?:.*?\S)?)\1/g, "$2"),
  )

/** Lines of YAML, whole and without the key in front, because text needs no quotes there. */
const valuesOf = (source: string) =>
  source.split(/\n/).flatMap((line) => {
    const whole = line.replace(/^\s*(-\s+)*/, "").replace(/\s+#.*$/, "")
    return [whole, whole.replace(/^("[^"]*"|'[^']*'|[^\s:#][^:#]*):\s+([|>][+-]?$)?/, "")]
  })

/** How text without quotes stands in a file. */
type Dialect = "prose" | "yaml"

export const dialectOf = (file: string): Dialect | undefined =>
  /\.mdx?$/i.test(file) ? "prose" : /\.ya?ml$/i.test(file) ? "yaml" : undefined

/**
 * Everything in a source file that can show up on the page as it is: text between tags,
 * the contents of string literals, and the words inside them, which is where class names
 * live. No parser: a wrong candidate costs nothing, because a token only counts when the
 * page changes in the same way.
 */
export function tokensOf(source: string, dialect?: Dialect): Map<string, number> {
  const tokens = new Map<string, number>()
  const add = (token: string) => tokens.set(token, (tokens.get(token) ?? 0) + 1)
  const text = (value: string) => {
    const token = textToken(value)
    if (token.length > 2 && token.length <= MAX_TEXT && /[\p{L}\p{N}]/u.test(token)) add(token)
  }
  for (const match of source.matchAll(/[>}]([^<>{}]+)(?=[<{])/g)) text(decode(match[1]!))
  if (dialect === "prose") for (const line of proseOf(source)) text(decode(line))
  if (dialect === "yaml") for (const line of new Set(valuesOf(source))) text(line)
  const literal = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g
  for (const match of source.matchAll(literal)) {
    const value = unescape(match[1] ?? match[2] ?? match[3] ?? "").replace(/\$\{[^}]*\}/g, " ")
    text(value)
    for (const word of value.split(/\s+/))
      if (word !== "" && word.length <= 80) add(wordToken(word))
  }
  return tokens
}

/** Above this many characters, only the lines between the first and the last change are read. */
const LONG = 256 * 1024
/** Read before and after the change as well. The tags and quotes of a text can be on other lines. */
const AROUND = 4000

/** Both versions without most of the lines that they begin and end with in common. */
function trimmed(before: string, after: string): [string, string] {
  const least = Math.min(before.length, after.length)
  let start = 0
  while (start < least && before[start] === after[start]) start++
  let end = 0
  while (end < least - start && before.at(-1 - end) === after.at(-1 - end)) end++
  start = start <= AROUND ? 0 : before.lastIndexOf("\n", start - AROUND) + 1
  end = Math.max(0, end - AROUND)
  const rest = before.slice(before.length - end)
  const line = rest.indexOf("\n")
  end = line < 0 ? 0 : rest.length - line
  return [before.slice(start, before.length - end), after.slice(start, after.length - end)]
}

/** Tokens that one version has more often than the other. */
export function tokenDelta(
  before: string,
  after: string,
  dialect?: Dialect,
): { removed: string[]; added: string[] } {
  const isLong = Math.max(before.length, after.length) > LONG
  const [from, to] = isLong ? trimmed(before, after) : [before, after]
  const [old, now] = [tokensOf(from, dialect), tokensOf(to, dialect)]
  const more = (a: Map<string, number>, b: Map<string, number>) =>
    [...a].filter(([token, count]) => count > (b.get(token) ?? 0)).map(([token]) => token)
  // Texts first: when the list is cut, they are the better evidence.
  const cut = (list: string[]) => list.sort().slice(0, MAX_TOKENS)
  return { removed: cut(more(old, now)), added: cut(more(now, old)) }
}
