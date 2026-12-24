import { isAgentOwner } from "../shared/protocol"
import { LATE_WINDOW, type Edit } from "./edits"
import type { StyleRules } from "./rules"
import { ownText, type Registry } from "./snapshot"
import type { Witnesses } from "./witnesses"

type Sources = {
  registry: Registry
  witnesses: Witnesses
  rules: StyleRules
  /** When the change of an element was last shown, by uid. */
  presented: Map<string, number>
}

/**
 * What an edit changed where it could not be seen: below or above the part of the page in
 * view. The page itself says so, by the words and class names it rewrote and the elements it
 * added. `touched` also counts what was shown already, `places` is what nobody saw.
 */
export function changedOutside(
  edit: Edit,
  { registry, witnesses, rules, presented }: Sources,
): { touched: boolean; places: Element[] } {
  const outside = isAgentOwner(edit.owner) ? registry.outOfView() : []
  if (outside.length === 0) return { touched: false, places: [] }
  const since = edit.receivedAt - LATE_WINDOW
  const wasShown = (element: Element) => {
    const uid = registry.find(element)
    return uid !== undefined && (presented.get(uid) ?? -Infinity) >= since
  }
  const hit = new Set<Element>()
  const rewritten = witnesses.rewrittenSince(since)
  // The same change in view was enough: nobody misses the other ninety rows of a table.
  const seen = new Set(
    rewritten.flatMap(({ element, tokens }) => (wasShown(element) ? [...tokens] : [])),
  )
  for (const element of registry.all())
    if (wasShown(element)) seen.add(witnesses.tokenOf(ownText(element)))

  for (const { element, tokens } of rewritten) {
    if (![...tokens].some((token) => edit.tokens.has(token) && !seen.has(token))) continue
    const place = standInFor(element, outside)
    if (place) hit.add(place)
  }
  const born = witnesses.bornSince(since)
  for (const element of outside) {
    const text = ownText(element)
    if (text === "" || !born.some((root) => root.contains(element))) continue
    const token = witnesses.tokenOf(text)
    if (edit.added.has(token) && !seen.has(token)) hit.add(element)
  }
  const ruled = edit.kind === "style" && !edit.shown ? rules.changes(() => registry.all()) : null
  if (ruled) for (const element of outside) if (ruled(element) === element) hit.add(element)

  const places = [...hit].filter(
    (element) =>
      !wasShown(element) &&
      // What contains another one of them speaks for it.
      ![...hit].some((other) => other !== element && other.contains(element)),
  )
  return { touched: hit.size > 0, places }
}

/** The followed element that stands for one that was touched. */
const standInFor = (touched: Element, followed: Element[]) =>
  followed.find((candidate) => candidate === touched) ??
  followed.find((candidate) => touched.contains(candidate)) ??
  followed.find((candidate) => candidate.contains(touched))
