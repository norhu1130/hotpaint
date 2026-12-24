import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { count, expect, test, type Sample, type TraceItem } from "./app"
import { REPO } from "./consumer"

/**
 * Sessions of Claude Code as they really went, recorded by scripts/record-live.mjs. The
 * tools, their order and their timing were Claude's choice, so these cases hold what the
 * hand-written ones could only assume.
 */
type Trace = { id: string; route: string; target: string; items: TraceItem[] }
const folder = join(REPO, "tests/traces")
const traces = readdirSync(folder)
  .filter((name) => name.endsWith(".json"))
  .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")) as Trace)

const named = (sample: Sample) => sample.tag !== null && sample.outline !== null
for (const trace of traces) {
  test(`R-${trace.id} a recorded session gets a named cue while it is watched`, async ({ app }) => {
    await app.open(trace.route)
    await app.replay(trace.items)
    // Until the last cue is over.
    await app.page.waitForTimeout(4500)
    const samples = await app.samples()
    const trail = (await app.trail()).join("\n")
    expect(count(samples, named), trail).toBeGreaterThan(0)
    expect(trail).toContain("shown:")
  })

  test(`R-${trace.id} and is pointed out on return when the tab was hidden`, async ({ app }) => {
    await app.open(trace.route)
    await app.turn("hidden")
    await app.replay(trace.items)
    // Longer than a cue would take to begin.
    await app.page.waitForTimeout(1500)
    expect(count(await app.samples(), named)).toBe(0)
    await app.turn("visible")
    // Until the edits are explained and offered.
    await app.page.waitForTimeout(3000)
    const trail = (await app.trail()).join("\n")
    expect(count(await app.samples(), named), trail).toBeGreaterThan(0)
  })
}
