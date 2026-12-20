import { writeFileSync } from "node:fs"
import { expect, test } from "./app"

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
