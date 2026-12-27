import { expect, test, vi } from "vitest"
import { Lookback } from "../../src/runtime/lookback"
import type { Visit } from "../../src/runtime/visits"
import { frame, snap, stylesOf } from "./frames"

/** A page with two elements, each with a rule of its own that is red since the visit. */
function site() {
  const element = (name: string) =>
    ({
      name,
      childNodes: [],
      getClientRects: () => [{}],
      getAttribute: () => name,
      matches: (selector: string) => selector === `.${name}`,
    }) as unknown as Element & { name: string }
  const look = (name: string, color: string) =>
    snap(name, { parentKey: name, styles: stylesOf({ color }) })
  const visitOf = (name: string): Visit => ({
    at: 0,
    texts: new Set(),
    classes: new Set([name]),
    rules: new Map([[name, ""]]),
    looks: frame(look(name, "black")),
  })
  let page = "/blog"
  let elements: Element[] = []
  const placed: number[] = []
  const reads = vi.fn<(before?: Map<string, string>) => string[]>((before) =>
    before ? [...before.keys()].map((name) => `.${name}`) : [],
  )
  const lookback = new Lookback({
    registry: {
      all: () => elements,
      locate: () => undefined,
      measure: ({ name }: { name: string }) => look(name, "red"),
    },
    witnesses: { salt: "", tokenOf: (text: string) => text },
    rules: { openedAt: 0, selectorsSince: reads },
    page: () => page,
    revision: () => 1,
    touring: () => false,
    placed: (seq: number) => placed.push(seq),
    offer: () => {},
    log: () => {},
  } as unknown as ConstructorParameters<typeof Lookback>[0])
  return {
    lookback,
    placed,
    reads,
    edit: (seq: number, owner: string) =>
      lookback.addElsewhere({ seq, owner, page: "/blog", kind: "style", added: [] }),
    open: (name: string) => {
      page = `/${name}`
      elements = [element(name)]
      lookback.enter(visitOf(name))
      lookback.search()
      return lookback.take()
    },
  }
}

test("style edits for two pages are found on both of them", () => {
  const { edit, open, placed } = site()
  edit(1, "claude")
  edit(2, "codex")
  expect(open("hero")?.change.uid).toBe("hero")
  expect(placed).toContain(1)
  expect(open("price")?.change.uid).toBe("price")
})

test("the rules of the page are read once for all edits that wait", () => {
  const { edit, open, reads } = site()
  for (let seq = 1; seq <= 40; seq++) edit(seq, "claude")
  reads.mockClear()
  open("hero")
  expect(reads).toHaveBeenCalledTimes(1)
})

test("an edit that turned out to be one of an agent does not count as your own", () => {
  const { edit, lookback, open } = site()
  lookback.noteOwn(1)
  lookback.forgetOwn(1)
  edit(1, "claude")
  expect(open("hero")).toBeDefined()
  lookback.noteOwn(2)
  edit(2, "claude")
  expect(open("price")).toBeUndefined()
})
