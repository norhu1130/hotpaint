import { fingerprint, normalizeText, textToken, wordToken } from "../shared/protocol"
import { styleActions } from "./diff"
import { textsOf } from "./snapshot"
import type { Frame, Snapshot, TargetChange } from "./types"

const MAX_VISITS = 20
/** So many class names in a row are hardly the same by chance. */
const LEAST_RUN = 4
const MAX_NAMES = 40

/** What a page was like when it was left. */
export type Visit = {
  /** When that was. */
  at: number
  texts: Set<string>
  /** Class attributes. */
  classes: Set<string>
  /** Style rules by selector. */
  rules: Map<string, string> | null
  /** What was in view, as it was measured. */
  looks: Frame
}

const classOf = (element: Element) => normalizeText(element.getAttribute("class") ?? "")

/** The pages that were open since the document was loaded, to tell later what is new on them. */
export class Visits {
  private pages = new Map<string, Visit>()

  note(page: string, elements: Element[], rules: Visit["rules"], looks: Frame) {
    const texts = new Set(elements.flatMap(textsOf))
    const classes = new Set(elements.map(classOf))
    this.pages.delete(page)
    this.pages.set(page, { at: performance.now(), texts, classes, rules, looks })
    if (this.pages.size > MAX_VISITS) this.pages.delete(this.pages.keys().next().value!)
  }

  of(page: string): Visit | undefined {
    return this.pages.get(page)
  }
}

/** Each run of class names in a list, because code puts them together from several strings. */
export function runsOf(names: string[]): string[] {
  const list = names.slice(0, MAX_NAMES)
  const runs: string[] = []
  for (let start = 0; start < list.length; start++)
    for (let end = start + LEAST_RUN; end <= list.length; end++)
      runs.push(list.slice(start, end).join(" "))
  return runs
}

/**
 * Finds the elements whose class names an edit brought. On a page that was open before, any
 * new name will do. Otherwise there have to be several in a row, because a page can well have
 * had one of them all along.
 */
export function classFinder(
  elements: Element[],
  salt: string,
  visit: Visit | undefined,
): (added: Set<string>) => Element[] {
  const byClass = new Map<string, Element[]>()
  for (const element of elements) {
    const value = classOf(element)
    if (value === "" || visit?.classes.has(value)) continue
    byClass.set(value, [...(byClass.get(value) ?? []), element])
  }
  const marked = [...byClass].map(([value, those]) => {
    const names = value.split(" ")
    const tokens = visit
      ? [textToken(value), ...names.map(wordToken)]
      : runsOf(names).map(textToken)
    return { those, tokens: tokens.map((token) => fingerprint(salt, token)) }
  })
  const byToken = new Map<string, number[]>()
  marked.forEach(({ tokens }, i) => {
    for (const token of tokens) byToken.set(token, [...(byToken.get(token) ?? []), i])
  })
  return (added) => {
    const found = new Set([...added].flatMap((token) => byToken.get(token) ?? []))
    return [...found].sort((a, b) => a - b).flatMap((i) => marked[i]!.those)
  }
}

/**
 * Where an element is, without the place in `body`: frameworks put elements of their own there
 * on the way from page to page.
 */
const placeOf = ({ parentKey, slot }: Snapshot) =>
  parentKey === "" ? "" : `${parentKey.replace(/^([\w-]+):\d+/, "$1")}:${slot}`

/** Hover, focus and press of the element itself, without those around it. */
const ownState = ({ interaction }: Snapshot) => interaction.slice(0, 3)

/**
 * How an element looks now against how it looked when its page was left. Undefined when it was
 * not measured then, cannot be told from others, or has the pointer on it in only one of them.
 */
export function sinceVisit(now: Snapshot, { looks }: Visit): TargetChange | undefined {
  const alike = [...looks.values()].filter(
    (known) => known.tag === now.tag && known.text === now.text && placeOf(known) === placeOf(now),
  )
  const [known] = alike
  if (!known || alike.length > 1 || ownState(known) !== ownState(now)) return undefined
  const { uid, interaction } = now
  const { width, height } = known.rect
  return {
    uid,
    before: { ...known, uid, rect: { ...now.rect, width, height } },
    after: now,
    // The pointer is always over something around the element, on the way in or out.
    actions: styleActions({ ...known, interaction }, now),
  }
}
