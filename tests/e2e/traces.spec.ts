import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { REPO } from "./consumer"
import { count, expect, test, type Sample, type TraceItem } from "./app"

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
const see = (page: import("@playwright/test").Page, state: "hidden" | "visible") =>
  page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { get: () => state, configurable: true })
    document.dispatchEvent(new Event("visibilitychange"))
  }, state)

for (const trace of traces) {
  test(`R-${trace.id} a recorded session gets a named cue while it is watched`, async ({ app }) => {
    await app.open(trace.route)
    await app.replay(trace.items)
    await app.page.waitForTimeout(4500)
    const samples = await app.samples()
    const trail = (await app.trail()).join("\n")
    expect(count(samples, named), trail).toBeGreaterThan(0)
    expect(trail).toContain("shown:")
  })

  test(`R-${trace.id} and is pointed out on return when the tab was hidden`, async ({ app }) => {
    await app.open(trace.route)
    await see(app.page, "hidden")
    await app.replay(trace.items)
    await app.page.waitForTimeout(1500)
    expect(count(await app.samples(), named)).toBe(0)
    await see(app.page, "visible")
    await app.page.waitForTimeout(3000)
    const trail = (await app.trail()).join("\n")
    expect(count(await app.samples(), named), trail).toBeGreaterThan(0)
  })
}
