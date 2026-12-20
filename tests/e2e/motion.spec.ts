import { mkdirSync } from "node:fs"
import { expect, test } from "./app"

/** Recordings for visual review. Synthetic hook events with real file changes, not live Claude. */
test.use({ video: { mode: "on", size: { width: 1280, height: 800 } } })

const HERO = ["/", "app/Hero.tsx"] as const
const RECIPES = ["/recipes", "app/recipes/page.tsx"] as const

for (const [name, [path, file], from, to] of [
  ["E02-heading", HERO, "Build faster", "Build something amazing"],
  ["E03-move", HERO, "flex-start", "flex-end"],
  ["E04-color", HERO, "#171717", "#4F46E5"],
  ["E05-size", HERO, "fontSize: 40", "fontSize: 56"],
  ["E24-border", RECIPES, "2px solid #171717", "6px solid #dc2626"],
  [
    "E25-sweep",
    RECIPES,
    "height: 40 }}",
    'height: 40, backgroundImage: "linear-gradient(#eee, #999)" }}',
  ],
  [
    "E26-restyle",
    RECIPES,
    "{{ width: 240 }}>Plain",
    '{{ width: 240, fontStyle: "italic", fontWeight: 700 }}>Plain',
  ],
  ["E27-spacing", RECIPES, "padding: 8, background", "padding: 24, background"],
  ["E28-transform", RECIPES, '"#eeeeee" }}>Turned', '"#eeeeee", rotate: "20deg" }}>Turned'],
  ["E29-reflow", RECIPES, '"flex-start"', '"flex-end"'],
  ["E30-appear", RECIPES, "{/* slot */}", "<p>Brand new line</p>"],
  [
    "E32-page",
    ["/recipes", "app/layout.tsx"],
    "<body>",
    '<body style={{ background: "#fef3c7" }}>',
  ],
] as const)
  test(`G5 record ${name}`, async ({ app }) => {
    mkdirSync("evidence/motion", { recursive: true })
    const remote: string[] = []
    app.page.on("request", (request) => {
      if (!["localhost", "127.0.0.1"].includes(new URL(request.url()).hostname))
        remote.push(request.url())
    })
    const errors: string[] = []
    app.page.on("pageerror", (error) => errors.push(error.message))
    await app.open(path)
    await app.edit(file, from, to)
    for (let i = 0; i < 30; i++)
      await app.page.screenshot({
        path: `evidence/motion/${name}-${String(i).padStart(2, "0")}.png`,
      })
    await app.playback()
    expect(remote).toEqual([])
    expect(errors).toEqual([])
    const video = app.page.video()!
    await app.page.close()
    await video.saveAs(`evidence/motion/${name}.webm`)
  })
