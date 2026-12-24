import type { Rect } from "../runtime/types"

/** A box as a keyframe, for an outline that goes from one to another. */
export const boxFrame = (rect: Rect) => ({
  left: `${rect.x}px`,
  top: `${rect.y}px`,
  width: `${rect.width}px`,
  height: `${rect.height}px`,
})

export const place = (element: HTMLElement, rect: Rect) =>
  void Object.assign(element.style, boxFrame(rect))
