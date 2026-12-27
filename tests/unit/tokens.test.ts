import { expect, test } from "vitest"
import { tokenDelta, tokensOf } from "../../src/server/tokens"
import { fingerprint } from "../../src/shared/protocol"

test("a source change is told by the texts and class names that came and went", () => {
  const before = `<h1 className="mt-3 text-xl">Build faster</h1>\n<p>{count} items</p>\nconst a = { tint: "bg-oat" }`
  const after = `<h1 className="mt-8 text-xl">Build something\n  amazing</h1>\n<p>{count} items</p>\nconst a = { tint: "bg-butter" }`
  const { removed, added } = tokenDelta(before, after)
  expect(removed).toEqual(
    expect.arrayContaining(["t:Build faster", "w:mt-3", "w:bg-oat", "t:bg-oat"]),
  )
  expect(added).toEqual(
    expect.arrayContaining(["t:Build something amazing", "w:mt-8", "w:bg-butter"]),
  )
  // What stayed is not part of the change.
  for (const token of [...removed, ...added]) {
    expect(token).not.toBe("w:text-xl")
    expect(token).not.toContain("items")
  }
  // A formatter that only moves text around changes nothing a page could show.
  expect(tokenDelta("<p>One two</p>", "<p>\n  One\n  two\n</p>")).toEqual({
    removed: [],
    added: [],
  })
  // The same word on both sides gives the same fingerprint, another salt another one.
  expect(fingerprint("s", "t:Hi")).toBe(fingerprint("s", "t:Hi"))
  expect(fingerprint("s", "t:Hi")).not.toBe(fingerprint("z", "t:Hi"))
  expect(fingerprint("s", "t:Hi")).toMatch(/^[a-z0-9]{2,16}$/)
})

test("text in the source is compared as the page shows it", () => {
  expect([...tokensOf("<p>Don&apos;t &#8211; stop&hellip;</p>").keys()]).toContain(
    "t:Don't – stop…",
  )
  expect([...tokensOf("const a = 'it\\'s'").keys()]).toContain("t:it's")
})

test("text in YAML needs no quotes", () => {
  const before =
    'en:\n  title: Build faster # the heading\n  list:\n    - One thing\n  "a b": Old: new'
  const after = before.replace("faster", "better").replace("One thing", "Two things")
  const { removed, added } = tokenDelta(before, after, "yaml")
  expect(removed).toEqual(expect.arrayContaining(["t:Build faster", "t:One thing"]))
  expect(added).toEqual(expect.arrayContaining(["t:Build better", "t:Two things"]))
  expect(tokensOf(before, "yaml").has("t:Old: new")).toBe(true)
})

test("in a long file only what is around the change is read", () => {
  const lines = Array.from({ length: 60_000 }, (_, i) => `  "key${i}": "Text number ${i} of many"`)
  const before = `{\n${lines.join(",\n")}\n}`
  const delta = (after: string) => tokenDelta(before, after)
  const changed = delta(before.replace("Text number 30000 of", "Words number 30000 of"))
  expect(changed.removed).toContain("t:Text number 30000 of many")
  expect(changed.added).toContain("t:Words number 30000 of many")
  expect(changed.added.join()).not.toContain("29999")
  // At both ends, with nothing in common before or after it.
  expect(delta(before.replace("{", '{ "a": "Very first",')).added).toContain("t:Very first")
  expect(delta(before.replace(/\}$/, ', "z": "Very last" }')).added).toContain("t:Very last")
  expect(delta(before)).toEqual({ removed: [], added: [] })
  const page = (title: string) => {
    const rows = lines.map((line) => `<li>${line}</li>`).join("\n")
    return `${rows}\n<h1>\n  ${title}\n</h1>\n${rows}`
  }
  expect(tokenDelta(page("Old title"), page("New title"))).toEqual({
    removed: ["t:Old title"],
    added: ["t:New title"],
  })
})
