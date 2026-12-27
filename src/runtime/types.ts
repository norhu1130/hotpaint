export type Rect = { x: number; y: number; width: number; height: number }

/** Paint of a box that a copy can interpolate from the old value to the new one. */
export const MORPH_NAMES = [
  "color",
  "backgroundColor",
  "borderRadius",
  "borderColor",
  "borderWidth",
  "boxShadow",
  "outline",
  "outlineOffset",
  "opacity",
] as const

/** Look of a line of text. */
export const RESTYLE_NAMES = [
  "fontWeight",
  "fontSize",
  "fontFamily",
  "fontStyle",
  "letterSpacing",
  "wordSpacing",
  "lineHeight",
  "textTransform",
  "textAlign",
  "textDecorationLine",
  "textDecorationStyle",
  "textShadow",
] as const

export const SPACING_NAMES = ["padding", "margin", "gap"] as const

/**
 * Values that are compared but never drawn. `transform` joins the four transform properties,
 * `sweep` and `sweepText` join paint that cannot be rebuilt, `standback` joins the page's own
 * animation settings and `source` is what a media element shows.
 */
export const OPAQUE_NAMES = ["transform", "sweep", "sweepText", "standback", "source"] as const

export const STYLE_NAMES = [
  ...MORPH_NAMES,
  ...RESTYLE_NAMES,
  ...SPACING_NAMES,
  ...OPAQUE_NAMES,
] as const
export type StyleName = (typeof STYLE_NAMES)[number]

/** Properties behind `sweep`, in the order their values are joined. */
export const SWEEP_PROPERTIES = [
  "background-image",
  "background-size",
  "background-position",
  "background-repeat",
  "background-clip",
  "border-style",
  "border-image-source",
  "border-shape",
  "clip-path",
  "mask-image",
  "-webkit-mask-box-image-source",
  "-webkit-box-reflect",
  "filter",
  "backdrop-filter",
  "mix-blend-mode",
  "overflow",
  "object-fit",
  "object-position",
  "z-index",
  "column-rule-style",
  "text-overflow",
] as const

/** Inherited properties behind `sweepText`. A text fill that differs from the color follows. */
export const SWEEP_TEXT_PROPERTIES = [
  "font-kerning",
  "text-rendering",
  "list-style-type",
  "-webkit-text-stroke-width",
  "-webkit-font-smoothing",
] as const

export const STANDBACK_PROPERTIES = [
  "animation-name",
  "animation-duration",
  "transition-property",
  "transition-duration",
] as const

/** Separates joined values. It cannot occur in a computed value. */
export const JOIN = "\u0001"

/** An element without any of the four transform properties. */
export const UNTURNED = ["none", "none", "none", "none"].join(JOIN)

type Family = "morph" | "restyle" | "spacing" | "transform" | "sweep" | "standback"

const FAMILIES = new Map<StyleName, Family>([
  ...MORPH_NAMES.map((name) => [name, "morph"] as const),
  ...RESTYLE_NAMES.map((name) => [name, "restyle"] as const),
  ...SPACING_NAMES.map((name) => [name, "spacing"] as const),
  ["transform", "transform"],
  ["sweep", "sweep"],
  ["sweepText", "sweep"],
  ["source", "sweep"],
  ["standback", "standback"],
])
export const familyOf = (name: StyleName): Family => FAMILIES.get(name)!

/** uid of the page itself, which stands for `body`. */
export const PAGE_UID = "page"

export type Snapshot = {
  uid: string
  tag: string
  domId?: string
  /** Structural path of the parent element. */
  parentKey: string
  /** uid of the closest tracked ancestor, used to fold layout cascades. */
  ancestor?: string
  /** Content signature of the adjacent siblings. */
  neighbors: string
  slot: number
  /** Normalized text owned directly by this element, never text of descendants. */
  text: string
  /** Document coordinates. */
  rect: Rect
  /** Where its words stand next to child elements, as far as they are one line. */
  words?: Rect
  scroll: { x: number; y: number }
  /** Inside a fixed or sticky box, so scrolling changes its document position. */
  pinned: boolean
  styles: Record<StyleName, string>
  /** Hover, focus and press state of the element and its close ancestors. */
  interaction: string
  visible: boolean
  revision: number
}

export type VisualAction =
  | { kind: "text"; uid: string; before: string; after: string }
  | { kind: "move"; uid: string; from: Rect; to: Rect }
  | { kind: "style"; uid: string; property: StyleName; from: string; to: string }
  | { kind: "resize"; uid: string; from: Rect; to: Rect }
  /** The element is new on the page, or became visible. */
  | { kind: "appear"; uid: string }
  /** The element is gone or hidden. `rect` is where it was, `inside` what went with it. */
  | { kind: "leave"; uid: string; rect: Rect; inside: Snapshot[] }
  /** Several children of one container moved. Attached to the first of them. */
  | { kind: "reflow"; uid: string; items: { uid: string; from: Rect; to: Rect }[] }

export type Look = Pick<Snapshot, "text" | "styles">

/** Everything that happened to one element in one revision. */
export type TargetChange = {
  uid: string
  before: Snapshot
  after: Snapshot
  actions: VisualAction[]
  /** How it looked in between, when several edits are played as one. */
  via?: Look[]
}

type ActionOf<Kind extends VisualAction["kind"]> = Extract<VisualAction, { kind: Kind }>

export const actionsOf = <Kind extends VisualAction["kind"]>(change: TargetChange, kind: Kind) =>
  change.actions.filter((action): action is ActionOf<Kind> => action.kind === kind)

export const actionOf = <Kind extends VisualAction["kind"]>(change: TargetChange, kind: Kind) =>
  change.actions.find((action): action is ActionOf<Kind> => action.kind === kind)

/**
 * An element that stands somewhere else than before, or has another size, by this much.
 * `box` says that it paints a background, border or shadow, so that its size can be seen.
 */
export type Shift = {
  uid: string
  ancestor?: string
  dx: number
  dy: number
  dw: number
  dh: number
  box: boolean
}

/**
 * The changes between two frames, and everything that stands somewhere else since. `remade` has
 * the elements that were swapped for one like them, both the old and the new ones.
 */
export type Changes = TargetChange[] & { shifts?: Shift[]; remade?: Set<string> }

export type Frame = Map<string, Snapshot> & {
  /** Rendered but not measured: outside the viewport or past the target limit. */
  outside?: Set<string>
  /** Left out because a page animation is running on them. */
  animating?: Set<string>
  /** Boxes that paint nothing and are not followed for that reason. */
  plain?: Set<string>
  /** Styles of `body`. */
  page?: Snapshot
}
