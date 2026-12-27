import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { UserError } from "../cli/project"
import type { Review } from "./visit"

/** Tells a folder of an earlier report from one that belongs to the user. */
const MARK = "# Written by `hotpaint review`, and written anew each time.\n*\n"

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (char) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[char]};`)

/** An empty folder for the report. One with other files in it is left alone. */
export function clearFolder(folder: string) {
  mkdirSync(folder, { recursive: true })
  const names = readdirSync(folder)
  const ours =
    names.includes(".gitignore") && readFileSync(join(folder, ".gitignore"), "utf8") === MARK
  if (names.length > 0 && !ours)
    throw new UserError(`${folder} has other files in it. Give another folder with --out.`)
  for (const name of names) rmSync(join(folder, name), { recursive: true, force: true })
  writeFileSync(join(folder, ".gitignore"), MARK)
}

/** What there is to say about a page in one line. */
export function summaryOf({ before, after, changes, same }: Review): string {
  if (!before && !after) return "Neither version can be shown"
  if (!before) return "Only the new version can be shown"
  if (!after) return "Only the old version can be shown"
  if (changes.length > 0) return `${changes.length} ${changes.length === 1 ? "change" : "changes"}`
  return same
    ? "No visible change"
    : "Looks different, but Hotpaint could not tell which element changed"
}

const CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; background: #fafaf8; color: #171717; font: 15px/1.5 system-ui, sans-serif; }
main { max-width: 1120px; margin: 0 auto; padding: 40px 24px 80px; }
h1 { margin: 0; font-size: 22px; line-height: 1.3; }
h2 { margin: 0 0 4px; font-size: 18px; line-height: 1.3; overflow-wrap: anywhere; }
p { margin: 0; }
.quiet { color: #5f5d57; }
section { margin-top: 40px; padding-top: 32px; border-top: 1px solid #deddd8; }
img { display: block; max-width: 100%; height: auto; border: 1px solid #deddd8; background: #fff; }
.film { margin-top: 20px; }
ol { margin: 20px 0 0; padding-left: 28px; }
li { padding: 2px 0; overflow-wrap: anywhere; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-top: 24px; align-items: start; }
figure { margin: 0; min-width: 0; }
figcaption { margin-bottom: 6px; font-weight: 600; }
@media (max-width: 640px) { .pair { grid-template-columns: 1fr; } }
`

function notesOf({ notes, changes, played, restless }: Review): string[] {
  return [
    ...notes,
    ...(played < changes.length ? [`The animation shows the first ${played} changes.`] : []),
    ...(restless > 0
      ? [
          `${restless} ${restless === 1 ? "place changes" : "places change"} by ${restless === 1 ? "itself" : "themselves"} on every load and ${restless === 1 ? "is" : "are"} left out.`,
        ]
      : []),
  ]
}

/** Writes the report and returns the path of the page to open. */
export function writeReport(folder: string, title: string, reviews: Review[]): string {
  const pages: object[] = []
  const parts = reviews.map((review, index) => {
    const save = (name: string, data: Buffer | null) => {
      if (!data) return null
      const file = `${index + 1}-${name}.webp`
      writeFileSync(join(folder, file), data)
      return file
    }
    const page = escape(review.page)
    const film = save("changes", review.film)
    const files = {
      film,
      before: save("before", review.before),
      after: save("after", review.after),
    }
    const { changes, played } = review
    pages.push({
      page: review.page,
      summary: summaryOf(review),
      notes: notesOf(review),
      changes,
      played,
      files,
    })
    const figures = [
      ["Before", files.before],
      ["After", files.after],
    ].flatMap(([name, file]) =>
      file
        ? `<figure><figcaption>${name}</figcaption><a href="${file}"><img src="${file}" alt="${page} ${name!.toLowerCase()} the change"></a></figure>`
        : [],
    )
    return [
      `<section><h2>${page}</h2><p>${summaryOf(review)}</p>`,
      ...notesOf(review).map((note) => `<p class="quiet">${escape(note)}</p>`),
      film ? `<img class="film" src="${film}" alt="Animation of the changes on ${page}">` : "",
      review.changes.length > 0
        ? `<ol>${review.changes.map((text) => `<li>${escape(text)}</li>`).join("")}</ol>`
        : "",
      figures.length > 0 ? `<div class="pair">${figures.join("")}</div>` : "",
      "</section>",
    ].join("\n")
  })
  // The same for programs, such as the GitHub Action.
  writeFileSync(join(folder, "review.json"), `${JSON.stringify({ title, pages }, null, 2)}\n`)
  const path = join(folder, "index.html")
  writeFileSync(
    path,
    `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Visual review</title>
<style>${CSS}</style>
<main>
<h1>Visual review</h1>
<p class="quiet">${escape(title)}</p>
${parts.join("\n")}
</main>
</html>
`,
  )
  return path
}
