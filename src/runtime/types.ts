export type Rect = { x: number; y: number; width: number; height: number }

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
  scroll: { x: number; y: number }
  /** Inside a fixed or sticky box, so scrolling changes its document position. */
  pinned: boolean
  styles: Record<StyleName, string>
  /** Hover, focus and press state of the element and its close ancestors. */
  interaction: string
  visible: boolean
  revision: number
}

export const STYLE_NAMES = [
  "color",
  "backgroundColor",
  "fontWeight",
  "fontSize",
  "borderRadius",
] as const
export type StyleName = (typeof STYLE_NAMES)[number]

export type VisualAction =
  | { kind: "text"; uid: string; before: string; after: string }
  | { kind: "move"; uid: string; from: Rect; to: Rect }
  | { kind: "style"; uid: string; property: StyleName; from: string; to: string }
  | { kind: "resize"; uid: string; from: Rect; to: Rect }

/** Everything that happened to one element in one revision. */
export type TargetChange = {
  uid: string
  before: Snapshot
  after: Snapshot
  actions: VisualAction[]
}

export type Frame = Map<string, Snapshot>
