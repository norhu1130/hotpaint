// @vitest-environment node
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"

const SCRIPT = resolve(import.meta.dirname, "../../action/comment.mjs")

type Entry = { path: string; mode: string; type: string; sha: string }
type Comment = { id: number; body: string; user: { type: string; login?: string } }

/** What the script sends, each request with some of it. */
type Commit = { tree: string; parents: string[] }
type Sent = { body: string; tree: Entry[]; ref?: string; sha: string }

/** As much of GitHub as the script uses: comments, and Git objects by a made-up name. */
class GitHub {
  comments: Comment[] = []
  /** Whose token it is. That of a workflow belongs to nobody. */
  login: string | null = null
  refs = new Map<string, string>()
  trees = new Map<string, Entry[]>()
  commits = new Map<string, Commit>()
  /** Turns requests away, as for a token that may only read. */
  readOnly = false
  /** Runs once before a branch is moved, like another job that was faster. */
  meanwhile: (() => void) | null = null
  requests: string[] = []
  private count = 0
  private server!: Server
  url = ""

  name = () => `sha${++this.count}`

  async start() {
    this.server = createServer((request, response) => {
      let text = ""
      request.on("data", (chunk) => (text += chunk))
      request.on("end", () => {
        const path = request.url!.replace("/repos/o/r/", "")
        this.requests.push(`${request.method} ${path}`)
        const [status, body] = this.answer(request.method!, path, text ? JSON.parse(text) : null)
        response.writeHead(status, { "content-type": "application/json" })
        response.end(JSON.stringify(body))
      })
    })
    await new Promise<void>((done) => this.server.listen(0, "127.0.0.1", done))
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  stop() {
    this.server.closeAllConnections()
    this.server.close()
  }

  private answer(method: string, path: string, sent: unknown): [number, unknown] {
    const body = sent as Sent
    if (path === "/user") return this.login ? [200, { login: this.login }] : [403, {}]
    if (this.readOnly && method !== "GET") return [403, { message: "not accessible" }]
    const listed = /^issues\/12\/comments\?per_page=100&page=(\d+)$/.exec(path)
    if (listed) return [200, this.comments.slice((+listed[1]! - 1) * 100, +listed[1]! * 100)]
    if (path === "issues/12/comments") {
      const user = this.login ? { type: "User", login: this.login } : { type: "Bot" }
      this.comments.push({ id: this.comments.length + 1, body: body.body, user })
      return [201, {}]
    }
    const edited = /^issues\/comments\/(\d+)$/.exec(path)
    if (edited) {
      this.comments.find(({ id }) => id === +edited[1]!)!.body = body.body
      return [200, {}]
    }
    const sha = this.name()
    if (path === "git/blobs") return [201, { sha }]
    if (path === "git/trees") {
      this.trees.set(sha, body.tree)
      return [201, { sha }]
    }
    if (path === "git/commits") {
      this.commits.set(sha, sent as Commit)
      return [201, { sha }]
    }
    if (path.startsWith("git/ref/")) {
      const found = this.refs.get(path.slice("git/ref/".length))
      return found ? [200, { object: { sha: found } }] : [404, {}]
    }
    if (path.startsWith("git/commits/")) {
      const { tree } = this.commits.get(path.slice("git/commits/".length))!
      return [200, { tree: { sha: tree } }]
    }
    if (path.startsWith("git/trees/"))
      return [200, { tree: this.trees.get(path.slice("git/trees/".length)) }]
    const name = (body.ref ?? path).replace(/^(git\/)?refs\//, "")
    this.meanwhile?.()
    this.meanwhile = null
    const now = this.refs.get(name)
    const { parents } = this.commits.get(body.sha)!
    if (now !== parents[0]) return [422, { message: "not a fast forward" }]
    this.refs.set(name, body.sha)
    return [200, {}]
  }

  /** What is on the branch now. */
  folders(branch: string) {
    const { tree } = this.commits.get(this.refs.get(`heads/${branch}`)!)!
    return this.trees.get(tree)!.map(({ path }) => path)
  }

  keep(branch: string, ...paths: string[]) {
    const [tree, commit] = [this.name(), this.name()]
    const parent = this.refs.get(`heads/${branch}`)
    const known = parent ? this.trees.get(this.commits.get(parent)!.tree)! : []
    const news = paths.map((path) => ({ path, mode: "040000", type: "tree", sha: this.name() }))
    this.trees.set(tree, [...known, ...news])
    this.commits.set(commit, { tree, parents: parent ? [parent] : [] })
    this.refs.set(`heads/${branch}`, commit)
  }
}

let github: GitHub
let folder: string
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "hotpaint-action-"))
  github = new GitHub()
  await github.start()
})
afterEach(() => {
  github.stop()
  rmSync(folder, { recursive: true, force: true })
})

async function run(
  env: Record<string, string> = {},
  { changes = ["“Old” → “New”"], isPrivate = false, pull = true, failed = false } = {},
) {
  const files = { film: "1-changes.webp", before: "1-before.webp", after: "1-after.webp" }
  const page = { page: "/", summary: "1 change", notes: [], changes, played: 1, files }
  writeFileSync(join(folder, "review.json"), JSON.stringify({ title: "a and b", pages: [page] }))
  for (const name of Object.values(files)) writeFileSync(join(folder, name), name)
  const event = {
    repository: { private: isPrivate, default_branch: "main" },
    ...(pull ? { pull_request: { number: 12, head: { ref: "feature" } } } : {}),
  }
  writeFileSync(join(folder, "event.json"), JSON.stringify(event))
  writeFileSync(join(folder, "summary.md"), "")
  const child = spawn(process.execPath, [SCRIPT], {
    env: {
      PATH: process.env.PATH,
      REPORT: failed ? "" : folder,
      REPORT_URL: failed ? "" : "https://github.test/artifact",
      KEY: "review-0-1280x800",
      GITHUB_WORKFLOW: "Visual review",
      INPUT_TOKEN: "secret",
      INPUT_COMMENT: "true",
      INPUT_FOLDER: ".",
      GITHUB_API_URL: github.url,
      GITHUB_SERVER_URL: "https://github.test",
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ID: "7",
      GITHUB_EVENT_PATH: join(folder, "event.json"),
      GITHUB_STEP_SUMMARY: join(folder, "summary.md"),
      ...env,
    },
  })
  let output = ""
  child.stdout.on("data", (chunk) => (output += chunk))
  child.stderr.on("data", (chunk) => (output += chunk))
  const status = await new Promise((done) => child.once("close", done))
  expect(output).not.toContain("secret")
  return { status, output, summary: readFileSync(join(folder, "summary.md"), "utf8") }
}
const IMAGES = { INPUT_IMAGE_BRANCH: "pictures" }
const OWN = "pr-12-review-0-1280x800"

test("writes one comment and brings it up to date on the next run", async () => {
  // Somebody quotes an earlier comment. It stays theirs.
  const quoted = "<!-- hotpaint-review Visual review review-0-1280x800 --> look"
  github.comments.push({ id: 1, body: quoted, user: { type: "User" } })
  await run()
  await run({}, { changes: ["“New” → “Newer”"] })
  expect(github.comments).toHaveLength(2)
  expect(github.comments[0]!.body).toBe(quoted)
  expect(github.comments[1]!.body).toContain("“New” → “Newer”")
  expect(github.comments[1]!.body).toContain('href="https://github.test/artifact"')
  expect(github.comments[1]!.body).not.toContain("<img")
})

test("finds its comment on a later page, and gives every app its own", async () => {
  for (let id = 1; id <= 130; id++) github.comments.push({ id, body: "hi", user: { type: "User" } })
  await run()
  await run()
  expect(github.comments).toHaveLength(131)
  await run({ INPUT_FOLDER: "./apps/shop/", KEY: "review-0-apps-shop-1280x800" })
  expect(github.comments).toHaveLength(132)
  expect(github.comments[131]!.body).toContain("of <code>apps/shop</code>")
})

test("keeps the results of different sizes, jobs and workflows apart", async () => {
  await run()
  await run({ KEY: "review-1-390x844" })
  await run({ GITHUB_WORKFLOW: "Nightly --> " })
  await run()
  expect(github.comments).toHaveLength(3)
  expect(github.comments[2]!.body.split("\n")[0]).toMatch(/^<!-- [^>]* -->$/)
})

test("finds its comment with the token of a person too, and only that of this person", async () => {
  const quoted = "<!-- hotpaint-review Visual review review-0-1280x800 --> look"
  github.comments.push({ id: 1, body: quoted, user: { type: "User", login: "other" } })
  github.login = "owner"
  await run()
  await run({}, { changes: ["“New” → “Newer”"] })
  expect(github.comments).toHaveLength(2)
  expect(github.comments[0]!.body).toBe(quoted)
  expect(github.comments[1]!.body).toContain("“New” → “Newer”")
})

test("marks an earlier result as outdated when a review fails, until one works again", async () => {
  await run({}, { failed: true })
  expect(github.comments).toEqual([])
  await run()
  const result = github.comments[0]!.body
  await run({}, { failed: true })
  await run({}, { failed: true })
  expect(github.comments[0]!.body.match(/Outdated\./g)).toHaveLength(1)
  expect(github.comments[0]!.body).toContain("actions/runs/7")
  expect(github.comments[0]!.body).toContain("“Old” → “New”")
  await run()
  expect(github.comments).toHaveLength(1)
  expect(github.comments[0]!.body).toBe(result)
})

test("shows words of the page as words", async () => {
  await run({}, { changes: ["“</code><img src=x> @everyone & #1” → “\n\n# Title”"] })
  expect(github.comments[0]!.body).toContain(
    "<code>“&#60;/code&#62;&#60;img src=x&#62; @everyone &#38; #1” → “ # Title”</code>",
  )
})

test("keeps the pictures of the latest run for each pull request", async () => {
  await run(IMAGES)
  expect(github.folders("pictures")).toEqual([OWN])
  github.keep("pictures", "pr-9")
  await run(IMAGES)
  expect(github.folders("pictures").sort()).toEqual([OWN, "pr-9"])
  const sha = github.refs.get("heads/pictures")
  expect(github.comments[0]!.body).toContain(
    `src="https://github.test/o/r/raw/${sha}/${OWN}/1-changes.webp"`,
  )
})

test("tries again when another job stored its pictures in the meantime", async () => {
  github.keep("pictures", "pr-9")
  github.meanwhile = () => github.keep("pictures", "pr-10")
  const { output } = await run(IMAGES)
  expect(output).toBe("")
  expect(github.folders("pictures").sort()).toEqual(["pr-10", OWN, "pr-9"])
})

test("never writes pictures to a branch with code", async () => {
  github.keep("pictures", "src")
  const before = new Map(github.refs)
  expect((await run(IMAGES)).output).toContain("has other files on it")
  expect((await run({ INPUT_IMAGE_BRANCH: "main" })).output).toContain("a branch with code")
  expect((await run({ INPUT_IMAGE_BRANCH: "feature" })).output).toContain("a branch with code")
  expect(github.refs).toEqual(before)
  expect(github.comments).toHaveLength(1)
})

test("shows the pictures of a private repository from its own address", async () => {
  expect((await run(IMAGES, { isPrivate: true })).output).toBe("")
  const sources = [...github.comments[0]!.body.matchAll(/<img src="([^"]*)"/g)].map(
    ([, src]) => src,
  )
  expect(sources).toHaveLength(3)
  for (const src of sources) expect(src).toMatch(/^https:\/\/github\.test\/o\/r\/raw\//)
})

test("warns and goes on when the token may only read, as for a fork", async () => {
  github.readOnly = true
  const { status, output, summary } = await run(IMAGES)
  expect(status).toBe(0)
  expect(output.match(/^::warning::/gm)).toHaveLength(2)
  expect(summary).toContain("“Old” → “New”")
})

test("writes only the summary outside of a pull request, or when told so", async () => {
  await run(IMAGES, { pull: false })
  await run({ INPUT_COMMENT: "false" })
  expect(github.requests).toEqual([])
})

test("cuts a long list instead of being refused", async () => {
  const changes = Array.from({ length: 80 }, (_, i) => `Change ${i} ${"&".repeat(700)}`)
  await run({}, { changes })
  const { body } = github.comments[0]!
  expect(body.length).toBeLessThan(65_536)
  expect(body).toMatch(/The rest is in the report/)
})
