import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, expect, test } from "vitest"
import { watchTree } from "../../src/server/tree"
import { watchProject, type FileChange } from "../../src/server/watch"
import { tempFolder } from "./folder"

let stop = () => {}
afterEach(() => stop())

async function project() {
  const root = tempFolder("watch")
  mkdirSync(join(root, "app"))
  mkdirSync(join(root, "node_modules/x"), { recursive: true })
  writeFileSync(join(root, "app/page.tsx"), "<h1>Old words</h1>")
  writeFileSync(join(root, "app/site.css"), ".a { color: red }")
  const seen: FileChange[] = []
  const watching = watchProject(root, (change) => seen.push(change))
  stop = watching.stop
  // The watcher of the system needs a moment before it reports.
  await new Promise((resolve) => setTimeout(resolve, 200))
  const until = async (count: number) => {
    for (let i = 0; i < 100 && seen.length < count; i++)
      await new Promise((resolve) => setTimeout(resolve, 20))
    return seen
  }
  return { root, seen, until, watching }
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

test("folders outside of the app are watched when they are named, and once", async () => {
  const top = tempFolder("templates")
  for (const folder of ["frontend", "templates/shop"])
    mkdirSync(join(top, folder), { recursive: true })
  writeFileSync(
    join(top, "templates/shop/home.html"),
    "<h1>{% block title %}Old words{% endblock %}</h1>",
  )
  const seen: FileChange[] = []
  const others = ["../templates", "../templates/shop", ".", "../nothing"]
  stop = watchProject(join(top, "frontend"), (change) => seen.push(change), others).stop
  await new Promise((resolve) => setTimeout(resolve, 200))
  writeFileSync(
    join(top, "templates/shop/home.html"),
    "<h1>{% block title %}New words{% endblock %}</h1>",
  )
  await new Promise((resolve) => setTimeout(resolve, 400))
  expect(seen).toMatchObject([
    { file: "../templates/shop/home.html", removed: ["t:Old words"], added: ["t:New words"] },
  ])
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

test("only the top of a package has build output, further down it is a route", async () => {
  const { root, seen, until } = await project()
  for (const file of ["build/a.js", "out/b.css", "coverage/c.js", "dist/d.js"]) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), "x")
  }
  for (const [index, name] of ["build", "out", "coverage", "dist"].entries()) {
    mkdirSync(join(root, "app", name))
    writeFileSync(join(root, "app", name, "page.tsx"), "<p>Route</p>")
    await until(index + 1)
  }
  expect(seen.map(({ file }) => file)).toEqual([
    "app/build/page.tsx",
    "app/out/page.tsx",
    "app/coverage/page.tsx",
    "app/dist/page.tsx",
  ])
})

test("packages of the same workspace are watched, others next to them are not", async () => {
  const top = tempFolder("workspace")
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(top, file)), { recursive: true })
    writeFileSync(join(top, file), text)
  }
  const manifest = (...names: string[]) =>
    JSON.stringify({ dependencies: Object.fromEntries(names.map((name) => [name, "*"])) })
  write("apps/web/package.json", manifest("@shop/ui", "react"))
  write("packages/ui/package.json", manifest("@shop/theme"))
  write("packages/ui/src/Button.tsx", "<b>Old label</b>")
  // Both packages need each other.
  write("packages/theme/package.json", manifest("@shop/ui"))
  write("packages/theme/site.css", ".a { color: red }")
  write("packages/unused/Card.tsx", "<b>Old</b>")
  write("node_modules/react/index.js", "x")
  // npm links at the top of the workspace, pnpm inside of each package.
  mkdirSync(join(top, "node_modules/@shop"))
  symlinkSync(join(top, "packages/ui"), join(top, "node_modules/@shop/ui"))
  mkdirSync(join(top, "packages/ui/node_modules/@shop"), { recursive: true })
  symlinkSync(join(top, "packages/theme"), join(top, "packages/ui/node_modules/@shop/theme"))

  const seen: FileChange[] = []
  stop = watchProject(join(top, "apps/web"), (change) => seen.push(change)).stop
  await new Promise((resolve) => setTimeout(resolve, 200))
  write("packages/unused/Card.tsx", "<b>New</b>")
  write("node_modules/react/index.js", "y")
  write("packages/ui/dist/Button.js", "x")
  write("packages/ui/src/Button.tsx", "<b>New label</b>")
  write("packages/theme/site.css", ".a { color: blue }")
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(seen.map(({ file }) => file).sort()).toEqual([
    "../../packages/theme/site.css",
    "../../packages/ui/src/Button.tsx",
  ])
  expect(seen.find(({ kind }) => kind === "markup")).toMatchObject({
    removed: ["t:Old label"],
    added: ["t:New label"],
  })
})

test("a file that is too large to compare is still reported, every time", async () => {
  const { root, until } = await project()
  const large = "x".repeat(9_000_000)
  writeFileSync(join(root, "app/page.tsx"), large)
  expect((await until(1))[0]).toMatchObject({ file: "app/page.tsx", removed: [], added: [] })
  writeFileSync(join(root, "app/page.tsx"), `${large}y`)
  expect((await until(2))[1]).toMatchObject({ file: "app/page.tsx", removed: [], added: [] })
})

test("translations and articles count, settings and notes for developers do not", async () => {
  const { root, seen, until } = await project()
  mkdirSync(join(root, "messages"))
  writeFileSync(join(root, "messages/ko.json"), '{ "title": "\\uc548\\ub155 \\"you\\"" }')
  expect((await until(1))[0]).toMatchObject({ kind: "markup" })
  expect(seen[0]!.added).toContain('t:안녕 "you"')
  writeFileSync(join(root, "app/post.md"), "# A **bold** title\n\n- See [the docs](/docs)\n")
  expect((await until(2))[1]!.added).toEqual(
    expect.arrayContaining(["t:A bold title", "t:See the docs"]),
  )
  for (const file of ["package.json", "tsconfig.app.json", "AGENTS.md", "README.md"])
    writeFileSync(join(root, file), "{}")
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(seen).toHaveLength(2)
})

test("a file is looked at on request, once, and only when it is watched", async () => {
  const { root, seen, watching } = await project()
  writeFileSync(join(root, "app/page.tsx"), "<h1>Asked for</h1>")
  watching.check(join(root, "app/page.tsx"))
  expect(seen).toHaveLength(1)
  expect(seen[0]!.added).toContain("t:Asked for")
  mkdirSync(join(root, "node_modules/x"), { recursive: true })
  writeFileSync(join(root, "node_modules/x/a.js"), "'a b'")
  watching.check(join(root, "node_modules/x/a.js"))
  watching.check(join(tmpdir(), "nothing-here.tsx"))
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(seen).toHaveLength(1)
})

test("a component whose styles alone changed counts as a stylesheet", async () => {
  const { root, seen, until } = await project()
  const file = join(root, "app/Card.vue")
  writeFileSync(file, "<template><p>Hi you</p></template>\n<style>p { color: red }</style>")
  await until(1)
  writeFileSync(file, "<template><p>Hi you</p></template>\n<style>p { color: blue }</style>")
  await until(2)
  writeFileSync(file, "<template><p>Hi all</p></template>\n<style>p { color: blue }</style>")
  await until(3)
  expect(seen.map(({ kind }) => kind)).toEqual(["markup", "style", "markup"])
})

test("a file that is replaced by a new one is still followed afterwards", async () => {
  const { root, seen, until } = await project()
  const file = join(root, "app/page.tsx")
  // How `sed -i`, many editors and agents save.
  const replace = (text: string) => {
    writeFileSync(join(root, "app/.page.tmp"), text)
    renameSync(join(root, "app/.page.tmp"), file)
  }
  replace("<h1>Second words</h1>")
  await until(1)
  replace("<h1>Third words</h1>")
  await until(2)
  writeFileSync(file, "<h1>Fourth words</h1>")
  await until(3)
  expect(seen.map(({ added }) => added)).toEqual([
    ["t:Second words"],
    ["t:Third words"],
    ["t:Fourth words"],
  ])
})

test("folders that are moved or made again are followed", async () => {
  const { root, seen, until } = await project()
  renameSync(join(root, "app"), join(root, "pages"))
  await until(4)
  expect(seen.map(({ file }) => file).sort()).toEqual([
    "app/page.tsx",
    "app/site.css",
    "pages/page.tsx",
    "pages/site.css",
  ])
  writeFileSync(join(root, "pages/page.tsx"), "<h1>Moved words</h1>")
  expect((await until(5))[4]).toMatchObject({ file: "pages/page.tsx", added: ["t:Moved words"] })
  mkdirSync(join(root, "app/deep/er"), { recursive: true })
  writeFileSync(join(root, "app/deep/er/Card.tsx"), "<p>Deep words</p>")
  expect((await until(6))[5]).toMatchObject({ file: "app/deep/er/Card.tsx" })
  rmSync(join(root, "app"), { recursive: true })
  expect((await until(7))[6]).toMatchObject({ removed: ["t:Deep words"] })
})

test.skipIf(process.getuid?.() === 0)(
  "a folder that cannot be read does not stop the others",
  async () => {
    const top = tempFolder("locked")
    for (const folder of ["data", "src"]) mkdirSync(join(top, folder))
    chmodSync(join(top, "data"), 0)
    const seen: string[] = []
    const errors: unknown[] = []
    const tree = watchTree(top, {
      skip: () => false,
      changed: (_, file) => seen.push(file),
      failed: (error) => errors.push(error),
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    mkdirSync(join(top, "later"), { mode: 0 })
    writeFileSync(join(top, "src/a.tsx"), "a")
    await new Promise((resolve) => setTimeout(resolve, 300))
    tree.close()
    for (const folder of ["data", "later"]) chmodSync(join(top, folder), 0o700)
    expect(seen).toContain("src/a.tsx")
    expect(errors).toHaveLength(1)
  },
)
