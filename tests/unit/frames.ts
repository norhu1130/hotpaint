import { STYLE_NAMES, type Frame, type Snapshot } from "../../src/runtime/types"

/** Every style that Hotpaint compares, empty where nothing is given. */
export const stylesOf = (own: Partial<Snapshot["styles"]> = {}) =>
  Object.fromEntries(STYLE_NAMES.map((name) => [name, own[name] ?? ""])) as Snapshot["styles"]

export function snap(uid: string, over: Partial<Snapshot> = {}): Snapshot {
  return {
    uid,
    tag: "button",
    parentKey: "main:0>div:0",
    neighbors: "|",
    slot: 0,
    text: "",
    rect: { x: 0, y: 0, width: 100, height: 40 },
    scroll: { x: 0, y: 0 },
    pinned: false,
    styles: stylesOf({
      color: "rgb(0, 0, 0)",
      backgroundColor: "rgb(255, 255, 255)",
      fontWeight: "400",
      fontSize: "16px",
      borderRadius: "0px",
    }),
    interaction: "000",
    visible: true,
    revision: 0,
    ...over,
  }
}

export const frame = (...items: Snapshot[]): Frame => new Map(items.map((item) => [item.uid, item]))
export const rect = (x: number, y: number, width = 100, height = 40) => ({ x, y, width, height })
