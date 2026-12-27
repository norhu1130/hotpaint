const MAX_RULES = 20_000
const MAX_CHANGED = 200
/** How long elements may wait for the class names of a new stylesheet. */
const MAX_BETWEEN = 2000
/** A rule for the pointer or the keyboard changes nothing until the user acts. */
const INTERACTIVE = /:(hover|focus|focus-visible|focus-within|active|visited|target)\b/

/** Every style rule of the page by selector. Order does not matter, the text does. */
function readRules(): Map<string, string> {
  const rules = new Map<string, string>()
  let count = 0
  const walk = (list: CSSRuleList) => {
    for (const rule of list) {
      if (count++ > MAX_RULES) return
      if (rule instanceof CSSStyleRule) {
        const text = rule.style.cssText
        rules.set(rule.selectorText, (rules.get(rule.selectorText) ?? "") + text)
      }
      // Media, layer and supports blocks, and nested rules.
      const inner = (rule as CSSGroupingRule).cssRules as CSSRuleList | undefined
      if (inner && inner.length > 0) walk(inner)
    }
  }
  for (const sheet of document.styleSheets) {
    try {
      walk(sheet.cssRules)
    } catch {
      // A stylesheet from another origin cannot be read.
    }
  }
  return rules
}

/** Selectors whose rule is new or reads differently, as something `matches` accepts. */
function changedSelectors(before: Map<string, string>, after: Map<string, string>): string[] {
  const changed: string[] = []
  for (const [selector, text] of after) {
    if (before.get(selector) === text || INTERACTIVE.test(selector)) continue
    // A pseudo-element paints inside its element.
    changed.push(selector.replace(/::[\w-]+(\([^)]*\))?/g, ""))
    if (changed.length >= MAX_CHANGED) break
  }
  return changed.filter((selector) => selector.trim() !== "")
}

const mostOf = (elements: Element[]) => Math.max(6, elements.length * 0.4)

function applies(element: Element, selector: string): boolean {
  try {
    return element.matches(selector)
  } catch {
    return false
  }
}

/**
 * Finds the element a changed rule applies to: the element itself or the closest one around
 * it, whose color or font it inherits. A selector that applies to most of the page, such as
 * `*` or `:root`, says nothing about where the change is.
 */
export function ruleMatcher(
  selectors: string[],
  elements: Element[],
): (element: Element) => Element | null {
  const limit = mostOf(elements)
  const specific = selectors.filter(
    (selector) => elements.filter((element) => applies(element, selector)).length <= limit,
  )
  return (element) => {
    for (
      let node: Element | null = element;
      node && node !== document.body;
      node = node.parentElement
    ) {
      const candidate = node
      if (specific.some((selector) => applies(candidate, selector))) return candidate
    }
    return null
  }
}

/** The elements that a selector applies to, unless that is most of the page. */
export function ruleFinder(elements: Element[]): (selector: string) => Element[] {
  const limit = mostOf(elements)
  const known = new Map<string, Element[]>()
  return (selector) => {
    let found = known.get(selector)
    if (!found) {
      found = elements.filter((element) => applies(element, selector))
      if (found.length > limit) found = []
      known.set(selector, found)
    }
    return found
  }
}

const CLASS = /\.((?:\\.|[\w-]|[^\0-\x7f])+)/g

/** The classes that rules are about, as they stand in the selectors. */
const classesOf = (rules: Map<string, string>) =>
  new Set([...rules.keys()].flatMap((selector) => selector.match(CLASS) ?? []))

/**
 * Whether the rules of a class that is in use have gone while another class came that nobody
 * has yet. CSS Modules and Tailwind do this for a moment: the new stylesheet is there before
 * the elements have their new class names, and stand without any style.
 */
export function isBetween(
  before: Map<string, string>,
  after: Map<string, string>,
  isUsed: (selector: string) => boolean,
): boolean {
  const old = classesOf(before)
  const now = classesOf(after)
  const gone = [...old].filter((name) => !now.has(name))
  if (gone.length === 0 || !gone.some(isUsed)) return false
  return [...now].some((name) => !old.has(name) && !isUsed(name))
}

/** The style rules of the page before and after an edit. */
export class StyleRules {
  /** A stylesheet came, went or was rewritten since the rules were read. */
  private changed = true
  private changedAt = 0
  /** When the stylesheet changed for whose class names the elements are waited for. */
  waitingSince: number | null = null
  /** As they were before the first open edit. */
  private before: Map<string, string> | null = null
  openedAt = 0
  /** As they were when the elements last had the class names for them. */
  private matching: Map<string, string> | null = null
  /** As they were when no edit was open. */
  settled: Map<string, string> | null = null

  touch() {
    this.changed = true
    this.changedAt = performance.now()
  }

  /** An edit begins. `early` says that the page may have changed before it was announced. */
  open(early: boolean) {
    if (this.before) return
    this.before = (early && this.changed ? this.settled : null) ?? readRules()
    this.openedAt = performance.now()
  }

  /** No edit is open any more. */
  close() {
    this.before = null
    this.matching = null
    this.waitingSince = null
  }

  /** Reading every rule takes a moment, so it is done only after a stylesheet changed. */
  settle() {
    if (!this.changed) return
    this.changed = false
    this.settled = readRules()
  }

  /** The page is between two stylesheets, and what it looks like now is on nobody's mind. */
  get between(): boolean {
    if (!this.before || !this.changed) return false
    if (performance.now() - this.changedAt > MAX_BETWEEN) return false
    const now = readRules()
    const between = isBetween(this.matching ?? this.before, now, (selector) => {
      try {
        return document.querySelector(selector) !== null
      } catch {
        return false
      }
    })
    this.waitingSince = between ? this.changedAt : null
    if (!between) this.matching = now
    return between
  }

  /** Selectors of the rules that changed since `open`, or since they read as given. */
  selectorsSince(before = this.before): string[] {
    return before ? changedSelectors(before, readRules()) : []
  }

  /** Finds the element to which a rule applies that changed since `open`. Null without one. */
  changes(elements: () => Element[]): ((element: Element) => Element | null) | null {
    const selectors = this.selectorsSince()
    return selectors.length > 0 ? ruleMatcher(selectors, elements()) : null
  }
}
