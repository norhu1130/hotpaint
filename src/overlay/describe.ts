import {
  actionsOf,
  actionOf,
  familyOf,
  JOIN,
  PAGE_UID,
  STANDBACK_PROPERTIES,
  SWEEP_PROPERTIES,
  SWEEP_TEXT_PROPERTIES,
  type StyleName,
  type TargetChange,
} from "../runtime/types"

export type Recipe =
  | "text"
  | "leave"
  | "appear"
  | "page"
  | "reflow"
  | "transform"
  | "spacing"
  | "move"
  | "restyle"
  | "morph"
  | "resize"
  | "sweep"
  | "standback"

/** One target gets one cue. The most specific explanation of what happened wins. */
export function recipeOf(change: TargetChange): Recipe {
  const kinds = new Set(change.actions.map((action) => action.kind))
  const styles = actionsOf(change, "style")
  const families = new Set(styles.map((action) => familyOf(action.property)))
  if (change.uid === PAGE_UID) return "page"
  if (kinds.has("text")) return "text"
  if (kinds.has("leave")) return "leave"
  if (kinds.has("appear")) return "appear"
  if (kinds.has("reflow")) return "reflow"
  if (families.has("transform")) return "transform"
  if (families.has("spacing")) return "spacing"
  if (kinds.has("move")) return "move"
  // A new font size is shown on the box, which is what changes most.
  const sized = styles.some((action) => action.property === "fontSize")
  if (families.has("restyle") && !sized) return "restyle"
  if (families.has("morph") || sized) return "morph"
  if (kinds.has("resize")) return "resize"
  if (families.has("sweep")) return "sweep"
  return "standback"
}

const NAMES: Record<StyleName, string> = {
  color: "text color",
  backgroundColor: "fill",
  borderRadius: "radius",
  borderColor: "border",
  borderWidth: "border width",
  boxShadow: "shadow",
  outline: "outline",
  outlineOffset: "outline offset",
  opacity: "opacity",
  fontWeight: "weight",
  fontSize: "size",
  fontFamily: "font",
  fontStyle: "style",
  letterSpacing: "tracking",
  wordSpacing: "word spacing",
  lineHeight: "line height",
  textTransform: "case",
  textAlign: "align",
  textDecorationLine: "decoration",
  textDecorationStyle: "decoration",
  textShadow: "text shadow",
  padding: "padding",
  margin: "margin",
  gap: "gap",
  transform: "transform",
  sweep: "appearance",
  sweepText: "text rendering",
  standback: "animation",
  source: "source",
}
const JOINED: Partial<Record<StyleName, readonly string[]>> = {
  sweep: SWEEP_PROPERTIES,
  sweepText: [...SWEEP_TEXT_PROPERTIES, "text-fill-color"],
  standback: STANDBACK_PROPERTIES,
}
const COLORS = new Set<StyleName>(["color", "backgroundColor", "borderColor"])
const ONE_COLOR = /^(rgba?|hsla?|color|oklch|oklab|lab|lch)\([^()]*\)$/
const MAX_VALUE = 16

/** The property behind a joined value that differs. */
function memberOf(property: StyleName, from: string, to: string): string {
  const members = JOINED[property]
  if (!members) return NAMES[property]
  const a = from.split(JOIN)
  const b = to.split(JOIN)
  const index = members.findIndex((_, i) => a[i] !== b[i])
  return (members[index] ?? NAMES[property]).replace(/^-webkit-/, "")
}

function short(property: StyleName, value: string): string {
  if (property === "fontFamily") return (value.split(",")[0] ?? value).replace(/["']/g, "").trim()
  // Any huge number makes the ends round. Tailwind writes infinity.
  if (property === "borderRadius" && Number.parseFloat(value) >= 999) return "full"
  return value
}

const size = ({ width, height }: { width: number; height: number }) =>
  `${Math.round(width)} × ${Math.round(height)}`

/** Words and swatches for the tag next to the name. Null when the motion says it all. */
export function noteOf(
  change: TargetChange,
  recipe: Recipe,
): (string | { color: string })[] | null {
  if (recipe === "text" || recipe === "move") return null
  if (recipe === "appear") return ["added"]
  if (recipe === "leave") return ["removed"]
  if (recipe === "reflow") return ["layout"]
  if (recipe === "resize") {
    const resize = actionOf(change, "resize")
    return resize ? [`size ${size(resize.from)} → ${size(resize.to)}`] : null
  }
  const styles = actionsOf(change, "style")
  const action = styles.find((style) => familyOf(style.property) === recipe) ?? styles[0]
  if (!action) return null
  const { property, from, to } = action
  const via = (change.via ?? []).map((look) => look.styles[property])
  const values = [from, ...via, to].filter((value, i, all) => value !== all[i - 1])
  const name = memberOf(property, from, to)
  if (JOINED[property] || property === "transform" || property === "source") return [name]
  if (COLORS.has(property) && values.every((value) => ONE_COLOR.test(value)))
    return [name, ...values.flatMap((color, i) => (i > 0 ? ["→", { color }] : [{ color }]))]
  const words = values.map((value) => short(property, value))
  return words.every((word) => word !== "" && word.length <= MAX_VALUE)
    ? [`${name} ${words.join(" → ")}`]
    : [name]
}
