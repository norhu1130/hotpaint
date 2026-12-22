import { writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { expect, test, travelled } from "./app"

/** From the first frame that shows the confirmed change to the first frame with a cue. */
test("first cue latency over five runs", async ({ app }) => {
  await app.open()
  const latencies: number[] = []
  let text = "Build faster"
  for (let i = 1; i <= 5; i++) {
    const next = `Build run ${"abcde"[i - 1]}`
    const from = (await app.samples()).length
    // No hint: the tentative outline would otherwise count as a cue.
    await app.edit("app/Hero.tsx", text, next, { tool: "Write" })
    await app.page.waitForFunction(
      (from) =>
        (window as unknown as { samples: { tag: unknown }[] }).samples
          .slice(from)
          .some((s) => s.tag),
      from,
    )
    const samples = (await app.samples()).slice(from)
    const changed = samples.find((s) => s.h1 === next)!.t
    latencies.push(Math.round(samples.find((s) => s.tag)!.t - changed))
    text = next
    await app.page.waitForTimeout(2500)
  }
  console.log("first cue latency (ms):", latencies.join(", "))
  writeFileSync("evidence/first-cue.json", JSON.stringify(latencies))
  for (const latency of latencies) expect(latency).toBeLessThan(500)
})

/** 190 elements are pushed down by one new line, and each of them is held and moved. */
test("frame times while 190 elements make room", async ({ app }) => {
  await app.open("/many")
  await app.page.waitForTimeout(1000)
  const idle = (await app.samples()).slice(-40)
  const call = { id: randomUUID(), file: "app/many/page.tsx", tool: "Write" as const }
  await app.hook({ ...call, phase: "PreToolUse" })
  app.write("app/many/page.tsx", ["{/* slot */}", '<p key="top">Pushed from the top</p>'])
  await app.hook({ ...call, phase: "PostToolUse" })
  const samples = await app.playback()
  const pushed = travelled(samples, (s) => s.crowd?.y)
  expect(pushed.distance).toBeGreaterThan(15)
  expect(pushed.heldUntilCue && pushed.oneWay).toBe(true)
  const gaps = (frames: { t: number }[]) =>
    frames
      .slice(1)
      .map((frame, i) => frame.t - frames[i]!.t)
      .sort((a, b) => a - b)
  const stats = (frames: { t: number }[]) => {
    const sorted = gaps(frames)
    const at = (part: number) =>
      Math.round(sorted[Math.floor((sorted.length - 1) * part)]! * 10) / 10
    return { median: at(0.5), p95: at(0.95), worst: at(1) }
  }
  const from = samples.findIndex((s) => s.tag)
  const cue = samples.slice(from - 1).filter((s, i) => i === 0 || s.tag || s.outline)
  const result = { idle: stats(idle), cue: stats(cue), frames: cue.length }
  console.log("frame times with 190 followers (ms):", JSON.stringify(result))
  writeFileSync("evidence/many.json", JSON.stringify(result))
  expect(result.cue.p95).toBeLessThan(34)
  expect(result.cue.worst).toBeLessThan(100)
})
