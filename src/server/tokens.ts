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

/**
 * Everything in a source file that can show up on the page as it is: text between tags,
 * the contents of string literals, and the words inside them, which is where class names
 * live. No parser: a wrong candidate costs nothing, because a token only counts when the
 * page changes in the same way.
 */
export function tokensOf(source: string, prose = false): Map<string, number> {
  const tokens = new Map<string, number>()
  const add = (token: string) => tokens.set(token, (tokens.get(token) ?? 0) + 1)
  const text = (value: string) => {
    const token = textToken(value)
    if (token.length > 2 && token.length <= MAX_TEXT && /[\p{L}\p{N}]/u.test(token)) add(token)
  }
  for (const match of source.matchAll(/[>}]([^<>{}]+)(?=[<{])/g)) text(decode(match[1]!))
  if (prose) for (const line of proseOf(source)) text(decode(line))
  const literal = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g
  for (const match of source.matchAll(literal)) {
    const value = unescape(match[1] ?? match[2] ?? match[3] ?? "").replace(/\$\{[^}]*\}/g, " ")
    text(value)
    for (const word of value.split(/\s+/))
      if (word !== "" && word.length <= 80) add(wordToken(word))
  }
  return tokens
}

/** Tokens that one version has more often than the other. */
export function tokenDelta(
  before: string,
  after: string,
  prose = false,
): { removed: string[]; added: string[] } {
  const [old, now] = [tokensOf(before, prose), tokensOf(after, prose)]
  const more = (a: Map<string, number>, b: Map<string, number>) =>
    [...a].filter(([token, count]) => count > (b.get(token) ?? 0)).map(([token]) => token)
  // Texts first: when the list is cut, they are the better evidence.
  const cut = (list: string[]) => list.sort().slice(0, MAX_TOKENS)
  return { removed: cut(more(old, now)), added: cut(more(now, old)) }
}
