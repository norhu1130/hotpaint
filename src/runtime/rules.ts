const MAX_RULES = 20_000
const MAX_CHANGED = 200
/** A rule for the pointer or the keyboard changes nothing until the user acts. */
const INTERACTIVE = /:(hover|focus|focus-visible|focus-within|active|visited|target)\b/

/** Every style rule of the page by selector. Order does not matter, the text does. */
export function readRules(): Map<string, string> {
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
export function changedSelectors(
  before: Map<string, string>,
  after: Map<string, string>,
): string[] {
  const changed: string[] = []
  for (const [selector, text] of after) {
    if (before.get(selector) === text || INTERACTIVE.test(selector)) continue
    // A pseudo-element paints inside its element.
    changed.push(selector.replace(/::[\w-]+(\([^)]*\))?/g, ""))
    if (changed.length >= MAX_CHANGED) break
  }
  return changed.filter((selector) => selector.trim() !== "")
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
  const matches = (element: Element, selector: string) => {
    try {
      return element.matches(selector)
    } catch {
      return false
    }
  }
  const limit = Math.max(6, elements.length * 0.4)
  const specific = selectors.filter(
    (selector) => elements.filter((element) => matches(element, selector)).length <= limit,
  )
  return (element) => {
    for (
      let node: Element | null = element;
      node && node !== document.body;
      node = node.parentElement
    ) {
      const candidate = node
      if (specific.some((selector) => matches(candidate, selector))) return candidate
    }
    return null
  }
}
