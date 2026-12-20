import { mkdirSync } from "node:fs"
import { expect, test } from "./app"

/** Recordings for visual review. Synthetic hook events with real file changes, not live Claude. */
test.use({ video: { mode: "on", size: { width: 1280, height: 800 } } })

for (const [name, from, to] of [
  ["E02-heading", "Build faster", "Build something amazing"],
  ["E03-move", "flex-start", "flex-end"],
  ["E04-color", "#171717", "#4F46E5"],
  ["E05-size", "fontSize: 40", "fontSize: 56"],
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
    await app.open()
    await app.edit("app/Hero.tsx", from, to)
    for (let i = 0; i < 16; i++)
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
