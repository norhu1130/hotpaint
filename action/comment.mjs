/** Tells the result of a review in the pull request and in the summary of the job. See action.yml. */
import { appendFileSync, readFileSync } from "node:fs"
import { join } from "node:path"

const MAX_LISTED = 30
/** GitHub refuses longer comments. */
const MAX_LENGTH = 65_000
const ATTEMPTS = 5

/**
 * @typedef {{ before?: string, after?: string, film?: string }} Files
 * @typedef {{ page: string, summary: string, notes: string[], changes: string[], files: Files }} Page
 * @typedef {{ title: string, pages: Page[] }} Review
 * @typedef {{ id: number, body: string, user?: { type: string, login: string } }} Comment
 * @typedef {{ path: string, mode: string, type: string, sha: string }} Entry
 */

const {
  REPORT = "",
  REPORT_URL,
  INPUT_TOKEN,
  INPUT_IMAGE_BRANCH = "",
  INPUT_FOLDER = ".",
} = process.env
const { GITHUB_API_URL, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env

/** Null when the review could not run. @type {Review | null} */
const result = REPORT ? JSON.parse(readFileSync(join(REPORT, "review.json"), "utf8")) : null
const event = JSON.parse(readFileSync(String(process.env.GITHUB_EVENT_PATH), "utf8"))
const number = event.pull_request?.number
const app = INPUT_FOLDER.replace(/^\.\/|\/+$/g, "").replace(/[^\w./-]/g, "_")
/** Every review of a pull request has a comment of its own, see `key` in run.mjs. */
const NAME = `${process.env.GITHUB_WORKFLOW ?? ""} ${process.env.KEY}`
// A comment of HTML must not end early.
const MARK = `<!-- hotpaint-review ${NAME.replace(/[^\w. -]|-{2,}/g, "_").trim()} -->`
const RUN = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`
const OUTDATED = /\n<p><strong>Outdated\.<\/strong>.*<\/p>/

class Refused extends Error {
  /** @param {number} status @param {string} text */
  constructor(status, text) {
    super(`GitHub answered ${status}: ${text}`)
    this.status = status
  }
}

/** @param {unknown} error */
const statusOf = (error) => (error instanceof Refused ? error.status : undefined)

/** @param {string} method @param {string} path @param {object} [body] */
const api = (method, path, body) => call(method, `repos/${GITHUB_REPOSITORY}/${path}`, body)

/**
 * @param {string} method
 * @param {string} path
 * @param {object} [body]
 * @returns {Promise<any>}
 */
async function call(method, path, body) {
  const response = await fetch(`${GITHUB_API_URL}/${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${INPUT_TOKEN}`,
      "content-type": "application/json",
      "user-agent": "hotpaint",
    },
    body: body && JSON.stringify(body),
  })
  if (!response.ok) throw new Refused(response.status, (await response.text()).slice(0, 300))
  return response.status === 204 ? null : response.json()
}

/**
 * Puts the pictures on a branch that has nothing else, in place of those of earlier runs for
 * this pull request, and returns the address of their folder.
 *
 * @param {string[]} names
 */
async function keepPictures(names) {
  const branch = INPUT_IMAGE_BRANCH.trim()
  if (branch === event.repository.default_branch || branch === event.pull_request.head.ref)
    throw new Error(`${branch} is a branch with code. Name one that is only for pictures.`)
  const files = []
  for (const name of names) {
    const content = readFileSync(join(REPORT, name)).toString("base64")
    const { sha } = await api("POST", "git/blobs", { content, encoding: "base64" })
    files.push({ path: name, mode: "100644", type: "blob", sha })
  }
  const { sha: folder } = await api("POST", "git/trees", { tree: files })
  const own = `pr-${number}-${process.env.KEY}`
  const ref = `heads/${branch.split("/").map(encodeURIComponent).join("/")}`
  for (let attempt = 1; ; attempt++) {
    const head = await api("GET", `git/ref/${ref}`).catch((error) => {
      if (statusOf(error) === 404) return null
      throw error
    })
    const parent = head?.object.sha
    const tree = { path: own, mode: "040000", type: "tree", sha: folder }
    /** @type {Entry[]} */
    let others = []
    if (parent) {
      const { tree: root } = await api("GET", `git/commits/${parent}`)
      others = (await api("GET", `git/trees/${root.sha}`)).tree
      if (others.some(({ path }) => !path.startsWith("pr-")))
        throw new Error(`${branch} has other files on it. Name a branch that is only for pictures.`)
    }
    const { sha: root } = await api("POST", "git/trees", {
      tree: [
        ...others
          .filter(({ path }) => path !== own)
          .map(({ path, mode, type, sha }) => ({ path, mode, type, sha })),
        tree,
      ],
    })
    const { sha } = await api("POST", "git/commits", {
      message: `Pictures of pull request ${number}`,
      tree: root,
      parents: parent ? [parent] : [],
    })
    try {
      if (parent) await api("PATCH", `git/refs/${ref}`, { sha, force: false })
      else await api("POST", "git/refs", { ref: `refs/heads/${branch}`, sha })
      return `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/raw/${sha}/${own}`
    } catch (error) {
      // Another pull request was faster.
      if (statusOf(error) !== 422 || attempt === ATTEMPTS) throw error
    }
  }
}

/**
 * Text of a page as text. Inside of `code` GitHub makes no mentions, links or references of it.
 * @param {string} text
 */
function code(text) {
  const escaped = text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`)
  return `<code>${escaped.replace(/\s+/g, " ")}</code>`
}

/** Without `pictures`, the address of their folder, there are only words. @param {Page} page @param {string} pictures */
function writePage({ page, summary, notes, changes, files }, pictures) {
  /** @param {string} file @param {string} width */
  const image = (file, width) =>
    `<img src="${pictures}/${encodeURIComponent(file)}" alt="" width="${width}">`
  const lines = [`<h3>${code(page)}</h3>`, `<p>${summary}</p>`]
  for (const note of notes) lines.push(`<p>${code(note)}</p>`)
  if (pictures && files.film) lines.push(`<p>${image(files.film, "100%")}</p>`)
  const listed = changes.slice(0, MAX_LISTED).map((change) => `<li>${code(change)}</li>`)
  const more = changes.length - listed.length
  if (listed.length > 0) lines.push(`<ol>${listed.join("")}</ol>`)
  if (more > 0) lines.push(`<p>${more} more in the report.</p>`)
  if (pictures && files.before && files.after)
    lines.push(
      "<details><summary>Before and after</summary><table>",
      "<tr><th>Before</th><th>After</th></tr>",
      `<tr><td>${image(files.before, "400")}</td><td>${image(files.after, "400")}</td></tr>`,
      "</table></details>",
    )
  return lines.join("\n")
}

/** @param {Review} review @param {string} pictures */
function write({ title, pages }, pictures) {
  const parts = pages.map((page) => writePage(page, pictures))
  const head = `${MARK}\n<h2>Visual review${app && app !== "." ? ` of ${code(app)}` : ""}</h2>`
  const report = `<a href="${REPORT_URL || RUN}">Report with animations and pictures</a>`
  const link = `<p>${report}, ${code(title)}</p>`
  let text = [head, link].join("\n")
  // Whole pages only, so that no element is cut open.
  for (const part of parts) {
    if (text.length + part.length > MAX_LENGTH) {
      text += `\n<p>The rest is in the report.</p>`
      break
    }
    text += `\n${part}`
  }
  return text
}

/**
 * The comment of an earlier run. Somebody else can quote its mark, and theirs is not ours to
 * change.
 */
async function findComment() {
  // The token of a workflow has no user, and writes as a bot.
  const me = await call("GET", "user").catch(() => null)
  for (let page = 1; ; page++) {
    /** @type {Comment[]} */
    const comments = await api("GET", `issues/${number}/comments?per_page=100&page=${page}`)
    const own = comments.find(
      ({ body, user }) =>
        body?.startsWith(MARK) && (me ? user?.login === me.login : user?.type === "Bot"),
    )
    if (own || comments.length < 100) return own
  }
}

/** @param {string | null} text Null when there is no new result. */
async function comment(text) {
  const own = await findComment()
  if (text) {
    if (own) await api("PATCH", `issues/comments/${own.id}`, { body: text })
    else await api("POST", `issues/${number}/comments`, { body: text })
  } else if (own) {
    // The job fails visibly. What must not happen is that an old result looks like a new one.
    const failed = `The <a href="${RUN}">last review</a> failed.`
    const notice = `\n<p><strong>Outdated.</strong> ${failed} This is the result of an earlier one.</p>`
    const known = own.body.replace(OUTDATED, "")
    const body = MARK + notice + known.slice(MARK.length)
    await api("PATCH", `issues/comments/${own.id}`, { body })
  }
}

/** @param {string} text */
const warn = (text) => console.log(`::warning::${text.replace(/\s+/g, " ")}`)

/** @param {unknown} error */
function reasonOf(error) {
  const reason = error instanceof Error ? error.message : String(error)
  const status = statusOf(error)
  if (status !== 403 && status !== 404) return reason
  return `${reason} The token may not do this. That is always so for a fork, and otherwise a matter of \`permissions\` in the workflow.`
}

/** The address of the pictures. Empty when the comment has to do without them. @param {Review} review */
async function publishPictures({ pages }) {
  if (!INPUT_IMAGE_BRANCH.trim() || number === undefined) return ""
  const names = pages.flatMap(({ files }) => Object.values(files).filter(Boolean))
  if (event.repository.private) {
    warn(
      "GitHub cannot show pictures of a private repository in a comment. It links to the report.",
    )
    return ""
  }
  if (names.length === 0) return ""
  try {
    return await keepPictures(names)
  } catch (error) {
    warn(`The pictures could not be stored: ${reasonOf(error)}`)
    return ""
  }
}

const body = result && write(result, await publishPictures(result))
if (body && process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${body}\n`)
if (process.env.INPUT_COMMENT === "true" && number !== undefined)
  try {
    await comment(body)
  } catch (error) {
    warn(`The comment could not be written: ${reasonOf(error)}`)
  }
