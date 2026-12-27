import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { type App, expect, test } from "./app"

const PAGE = "app/live/page.tsx"

/** Run the installed hook the way the agent does, with a payload in its form. */
function hook(app: App, agent: string, payload: object) {
  const child = spawn(
    "sh",
    [
      "-c",
      `node -e "try{require(require.resolve('hotpaint/hook',{paths:[process.cwd()]}))}catch{}" ${agent}`,
    ],
    { cwd: app.dir, stdio: ["pipe", "pipe", "inherit"] },
  )
  let output = ""
  child.stdout.on("data", (chunk) => (output += chunk))
  child.stdin.end(JSON.stringify({ session_id: agent, cwd: app.dir, ...payload }))
  return new Promise<{ status: number | null; output: string }>((resolve) =>
    child.once("close", (status) => resolve({ status, output })),
  )
}

test("E63 the tag names the agent that made the edit", async ({ app }) => {
  await app.open("/live")
  const call = { tool_name: "replace", tool_input: { file_path: join(app.dir, PAGE) } }
  const before = await hook(app, "gemini", { hook_event_name: "BeforeTool", ...call })
  // Gemini reads an answer. An empty one changes nothing.
  expect(before).toEqual({ status: 0, output: "{}" })
  app.write(PAGE, ["Card title", "Gemini title"])
  await hook(app, "gemini", { hook_event_name: "AfterTool", ...call })
  const samples = await app.playback()
  expect(samples.find((s) => s.tag)!.tag).toMatch(/^Gemini/)
  expect(samples.some((s) => s.marked === "Card title")).toBe(true)
})

test("E64 two agents at once each get their own name and color", async ({ app }) => {
  await app.open("/live")
  const colors = await app.page.evaluateHandle(() => {
    const seen = new Set<string>()
    const look = () => {
      const root = document.querySelector("hotpaint-overlay")!.shadowRoot!
      const [tag, arrow] = [root.querySelector(".tag"), root.querySelector(".pointer path")]
      if (tag && arrow) seen.add(`${tag.textContent} ${arrow.getAttribute("fill")}`)
      requestAnimationFrame(look)
    }
    look()
    return seen
  })
  const id = randomUUID()
  const patch = {
    tool_name: "apply_patch",
    tool_use_id: id,
    tool_input: { command: `*** Begin Patch\n*** Update File: ${PAGE}\n*** End Patch` },
  }
  expect(await hook(app, "codex", { hook_event_name: "PreToolUse", ...patch })).toEqual({
    status: 0,
    output: "",
  })
  app.write(PAGE, ["Card title", "Codex title"])
  await hook(app, "codex", { hook_event_name: "PostToolUse", ...patch })
  await app.playback()
  await app.edit(PAGE, "A line below everything", "A line by Claude")
  await expect
    .poll(async () => [
      ...new Set(
        (await app.samples()).flatMap((s) => (s.tag ? [s.tag.split(/[^A-Za-z]/)[0]] : [])),
      ),
    ])
    .toEqual([expect.stringMatching(/^Codex/), expect.stringMatching(/^Claude/)])
  expect(await colors.evaluate((seen) => [...seen])).toEqual(["Codex #10A37F", "Claude #FF5C35"])
})

test("E65 an agent without hooks is named while it runs through hotpaint run", async ({ app }) => {
  await app.open("/live")
  // Remember the file, so that it is restored afterwards.
  app.write(PAGE)
  const child = spawn(
    process.execPath,
    [
      join(app.dir, "node_modules/hotpaint/dist/cli.cjs"),
      // prettier-ignore
      "run",
      "--as",
      "aider",
      "--",
      "sh",
      "-c",
      `sleep 0.5; sed -i.bak 's/Card title/Title by a stranger/' ${PAGE}; rm ${PAGE}.bak; sleep 1; exit 3`,
    ],
    { cwd: app.dir, stdio: "ignore" },
  )
  const status = new Promise((resolve) => child.once("close", resolve))
  const samples = await app.playback()
  expect(samples.find((s) => s.tag)!.tag).toMatch(/^Aider/)
  expect(await status).toBe(3)
})
