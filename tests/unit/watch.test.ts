import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, test } from "vitest"
import { watchProject, type FileChange } from "../../src/server/watch"

let stop = () => {}
afterEach(() => stop())

async function project() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hotpaint watch ")))
  mkdirSync(join(root, "app"))
  mkdirSync(join(root, "node_modules/x"), { recursive: true })
  writeFileSync(join(root, "app/page.tsx"), "<h1>Old words</h1>")
  writeFileSync(join(root, "app/site.css"), ".a { color: red }")
  const seen: FileChange[] = []
  stop = watchProject(root, (change) => seen.push(change))
  // The watcher of the system needs a moment before it reports.
  await new Promise((resolve) => setTimeout(resolve, 200))
  const until = async (count: number) => {
    for (let i = 0; i < 100 && seen.length < count; i++)
      await new Promise((resolve) => setTimeout(resolve, 20))
    return seen
  }
  return { root, seen, until }
}

test("a changed UI file is reported with what came and went", async () => {
  const { root, until } = await project()
  writeFileSync(join(root, "app/page.tsx"), "<h1>New words</h1>")
  const [change] = await until(1)
  expect(change).toMatchObject({
    file: "app/page.tsx",
    kind: "markup",
    removed: ["t:Old words"],
    added: ["t:New words"],
  })
  expect(Math.abs(change!.at - Date.now())).toBeLessThan(2000)
})

test("styles, new files and deleted files count, rewrites without a change do not", async () => {
  const { root, seen, until } = await project()
  writeFileSync(join(root, "app/site.css"), ".a { color: blue }")
  expect((await until(1))[0]).toMatchObject({ file: "app/site.css", kind: "style" })
  mkdirSync(join(root, "app/new"))
  writeFileSync(join(root, "app/new/Card.tsx"), "<p>Fresh</p>")
  expect((await until(2))[1]).toMatchObject({ file: "app/new/Card.tsx", added: ["t:Fresh"] })
  rmSync(join(root, "app/new/Card.tsx"))
  expect((await until(3))[2]).toMatchObject({ file: "app/new/Card.tsx", removed: ["t:Fresh"] })
  // A formatter that finds nothing to do still writes the file.
  writeFileSync(join(root, "app/site.css"), ".a { color: blue }")
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(seen).toHaveLength(3)
})

test("dependencies, build output, hidden files and other file types are ignored", async () => {
  const { root, seen } = await project()
  writeFileSync(join(root, "node_modules/x/index.js"), "x")
  writeFileSync(join(root, "README.md"), "x")
  writeFileSync(join(root, "app/.page.tsx.swp"), "x")
  mkdirSync(join(root, ".next"))
  writeFileSync(join(root, ".next/a.css"), "x")
  await new Promise((resolve) => setTimeout(resolve, 400))
  expect(seen).toEqual([])
})
