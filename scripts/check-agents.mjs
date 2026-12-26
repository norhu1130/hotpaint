/**
 * Run the real command line agents on this computer against a scripted model on 127.0.0.1 and
 * look at what the bridge makes of the hooks that `init` wrote for them. No account is used:
 * every agent gets an empty home folder of its own, and no request leaves this computer.
 *
 *   npm run build && node scripts/check-agents.mjs [codex opencode gemini antigravity copilot run]
 *
 * The agents run in a sandbox of macOS that has no network but this computer and cannot read
 * this repository. An agent that ignores its settings would otherwise fall back to a model on
 * the internet and send it whatever it finds.
 *
 * It shows that an installed version of an agent runs the hooks and what it sends. What a real
 * model does with its tools is a different question.
 */
import { build } from "esbuild"
import { spawn, spawnSync } from "node:child_process"
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import WebSocket from "ws"

const REPO = fileURLToPath(new URL("..", import.meta.url))
const work = realpathSync(mkdtempSync(join(tmpdir(), "hotpaint agents ")))
const lib = join(work, "lib.mjs")
await build({
  stdin: {
    contents: `export * from "./src/server/bridge"
      export { writeDiscovery, removeDiscovery } from "./src/server/discovery"
      export { TARGETS } from "./src/cli/agents"
      export { addHooks } from "./src/cli/managed"`,
    resolveDir: REPO,
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: lib,
  mainFields: ["module", "main"],
  external: ["bufferutil", "utf-8-validate"],
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
  logLevel: "error",
})
const { startBridge, writeDiscovery, removeDiscovery, TARGETS, addHooks } = await import(
  pathToFileURL(lib).href
)

if (process.platform !== "darwin") {
  console.error("This check needs sandbox-exec of macOS to keep the agents off the network.")
  process.exit(2)
}
const SANDBOX = `(version 1)
(allow default)
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(allow network-outbound (remote unix-socket))
(deny file-read* file-write* (subpath ${JSON.stringify(REPO.replace(/\/$/, ""))}))`
const probe = spawnSync(
  "sandbox-exec",
  ["-p", SANDBOX, "sh", "-c", `curl -sm 5 https://example.com || ls ${JSON.stringify(REPO)}`],
  { encoding: "utf8", cwd: work },
)
if (probe.error || probe.status === 0 || probe.stdout !== "") {
  console.error("The sandbox does not hold. Nothing was started.")
  process.exit(2)
}

const PAGE = 'export default () => <h1 className="big">Old words</h1>\n'
const EDITED = PAGE.replace("Old words", "New words")
const PATCH = `*** Begin Patch
*** Update File: app/page.tsx
@@
-${PAGE.trimEnd()}
+${EDITED.trimEnd()}
*** End Patch
`

/** Answers with one edit, and with a goodbye once the result of the edit came back. */
function scriptedModel(answer) {
  const asked = []
  const server = createServer(async (request, response) => {
    let body = ""
    for await (const chunk of request) body += chunk
    asked.push({ url: request.url, body })
    const reply = request.method === "POST" ? answer(request.url, JSON.parse(body || "{}")) : null
    if (!reply) return response.writeHead(404).end("{}")
    if (!Array.isArray(reply)) {
      response.writeHead(200, { "content-type": "application/json" })
      return response.end(JSON.stringify(reply))
    }
    response.writeHead(200, { "content-type": "text/event-stream" })
    for (const event of reply) {
      if (event.type) response.write(`event: ${event.type}\n`)
      response.write(`data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`)
    }
    response.end()
  })
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({ url: `http://127.0.0.1:${server.address().port}`, asked, server }),
    ),
  )
}

const responses = (tool) => (url, body) => {
  if (!url.endsWith("/responses")) return null
  const done = JSON.stringify(body.input ?? "").includes("_call_output")
  const item = done
    ? {
        type: "message",
        id: "msg_1",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "Done.", annotations: [] }],
      }
    : tool(body)
  const usage = {
    input_tokens: 1,
    output_tokens: 1,
    total_tokens: 2,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens_details: { reasoning_tokens: 0 },
  }
  const response = { id: `resp_${done}`, object: "response", output: [item], usage }
  return [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { ...response, status: "completed" } },
  ]
}

const chat = (name, input) => (url, body) => {
  if (!url.endsWith("/chat/completions")) return null
  const tools = (body.tools ?? []).map((tool) => tool.function.name)
  const done = body.messages.some((message) => message.role === "tool") || !tools.includes(name)
  const delta = done
    ? { role: "assistant", content: "Done." }
    : {
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: "call_1",
            type: "function",
            function: { name, arguments: JSON.stringify(input) },
          },
        ],
      }
  const chunk = (part, finish_reason) => ({
    id: "c1",
    object: "chat.completion.chunk",
    created: 1,
    model: "scripted",
    choices: [{ index: 0, delta: part, finish_reason }],
  })
  return [chunk(delta, null), chunk({}, done ? "stop" : "tool_calls"), "[DONE]"]
}

const gemini = (name, input) => (url, body) => {
  if (!url.includes("enerateContent"))
    return url.includes("countTokens") ? { totalTokens: 1 } : null
  const done = JSON.stringify(body.contents ?? "").includes("functionResponse")
  const edits = JSON.stringify(body.tools ?? "").includes(`"${name}"`)
  const parts = done || !edits ? [{ text: "Done." }] : [{ functionCall: { name, args: input } }]
  const reply = {
    candidates: [{ content: { role: "model", parts }, finishReason: "STOP", index: 0 }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
  }
  return url.includes("stream") ? [reply] : reply
}

/** @type {Record<string, { version: [string, string[]], [detail: string]: any }>} */
const AGENTS = {
  codex: {
    version: ["codex", ["--version"]],
    answer: () =>
      responses((body) => {
        const custom = (body.tools ?? []).some((tool) => tool.name === "apply_patch")
        const id = { id: "item_1", call_id: "call_1", status: "completed" }
        return custom
          ? { type: "custom_tool_call", ...id, name: "apply_patch", input: PATCH }
          : {
              type: "function_call",
              ...id,
              name: "exec_command",
              arguments: JSON.stringify({ cmd: `apply_patch <<'EOF'\n${PATCH}EOF` }),
            }
      }),
    start(app, home, url) {
      writeFileSync(
        join(home, "config.toml"),
        `model = "scripted"\nmodel_provider = "scripted"\n[model_providers.scripted]\nname = "scripted"\nbase_url = "${url}/v1"\nwire_api = "responses"\n[projects.${JSON.stringify(app)}]\ntrust_level = "trusted"\n`,
      )
      // Its own sandbox cannot start inside the one around it, which is the stricter one.
      const args = ["exec", "--skip-git-repo-check", "--sandbox", "danger-full-access"]
      // The only hooks in this empty home and this app are the ones under test.
      args.push("--dangerously-bypass-hook-trust", "--ephemeral", "Change the heading")
      return ["codex", args, { CODEX_HOME: home }]
    },
  },
  opencode: {
    version: ["opencode", ["--version"]],
    answer: (app) =>
      chat("edit", {
        path: join(app, "app/page.tsx"),
        filePath: join(app, "app/page.tsx"),
        oldString: "Old words",
        newString: "New words",
      }),
    start(app, home, url) {
      writeFileSync(
        join(app, "opencode.json"),
        JSON.stringify({
          model: "scripted/scripted",
          provider: {
            scripted: {
              npm: "@ai-sdk/openai-compatible",
              name: "scripted",
              options: { baseURL: `${url}/v1`, apiKey: "none" },
              models: { scripted: { name: "scripted", tool_call: true } },
            },
          },
        }),
      )
      const args = ["run", "--standalone", "--auto", "Change the heading"]
      const xdg = ["CONFIG", "DATA", "CACHE", "STATE"].map((k) => [`XDG_${k}_HOME`, join(home, k)])
      return ["opencode", args, Object.fromEntries(xdg)]
    },
  },
  gemini: {
    version: ["gemini", ["--version"]],
    answer: (app) =>
      gemini("replace", {
        file_path: join(app, "app/page.tsx"),
        instruction: "Change the heading",
        old_string: "Old words",
        new_string: "New words",
      }),
    start(_app, home, url) {
      mkdirSync(join(home, ".gemini"))
      writeFileSync(
        join(home, ".gemini/settings.json"),
        JSON.stringify({
          tools: { enableHooks: true },
          security: { auth: { selectedType: "gemini-api-key" } },
        }),
      )
      const env = { GEMINI_API_KEY: "none", GOOGLE_GEMINI_BASE_URL: url }
      return ["gemini", ["--yolo", "-m", "gemini-2.5-pro", "-p", "Change the heading"], env]
    },
  },
  antigravity: {
    version: ["agy", ["--version"]],
    answer: (app) =>
      gemini("edit_file", {
        Path: join(app, "app/page.tsx"),
        Target: "Old words",
        Replacement: "New words",
      }),
    start(app, home, url) {
      const settings = join(home, ".gemini/antigravity-cli/settings.json")
      mkdirSync(dirname(settings), { recursive: true })
      writeFileSync(
        settings,
        JSON.stringify({
          modelProvider: "gemini",
          trustedWorkspaces: [app],
          enableTelemetry: false,
        }),
      )
      const env = { GEMINI_API_KEY: "none", GOOGLE_GEMINI_BASE_URL: url }
      const args = ["--no-server", "--dangerously-skip-permissions", "-p", "Change the heading"]
      return ["agy", args, env]
    },
  },
  copilot: {
    version: ["copilot", ["--version"]],
    answer: (app) =>
      chat("edit", {
        path: join(app, "app/page.tsx"),
        old_str: "Old words",
        new_str: "New words",
      }),
    start(_app, home, url) {
      mkdirSync(join(home, ".copilot"))
      writeFileSync(
        join(home, ".copilot/providers.json"),
        JSON.stringify({
          providers: [{ name: "local", type: "openai", baseUrl: `${url}/v1` }],
          models: [{ id: "scripted", provider: "local" }],
        }),
      )
      const args = ["--model", "local/scripted", "--allow-all-tools", "-p", "Change the heading"]
      return [
        "copilot",
        args,
        { COPILOT_OFFLINE: "true", COPILOT_AUTO_UPDATE: "false", COPILOT_ALLOW_ALL: "true" },
      ]
    },
  },
  /** An agent without hooks, here a shell that writes the file. */
  run: {
    version: ["node", ["--version"]],
    owner: "aider",
    answer: () => () => null,
    start: (app) => [
      process.execPath,
      [
        join(app, "node_modules/hotpaint/dist/cli.cjs"),
        // prettier-ignore
        "run",
        "--as",
        "aider",
        "--",
        "sh",
        "-c",
        "sleep 1; sed -i.bak 's/Old words/New words/' app/page.tsx; sleep 1",
      ],
      {},
    ],
  },
}

const asked = process.argv.slice(2)
let failed = false
for (const [id, agent] of Object.entries(AGENTS)) {
  if (asked.length > 0 && !asked.includes(id)) continue
  const found = spawnSync(agent.version[0], agent.version[1], { encoding: "utf8" })
  if (found.error) {
    console.log(`${id}: not installed`)
    continue
  }
  const app = join(work, id)
  const home = join(work, `${id} home`)
  for (const folder of [join(app, "app"), home]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(app, "app/page.tsx"), PAGE)
  writeFileSync(join(app, "package.json"), "{}")
  const installed = join(app, "node_modules/hotpaint")
  mkdirSync(installed, { recursive: true })
  cpSync(join(REPO, "dist"), join(installed, "dist"), { recursive: true })
  cpSync(join(REPO, "package.json"), join(installed, "package.json"))
  const target = TARGETS.find((candidate) => candidate.id === id)
  if (target) {
    mkdirSync(dirname(join(app, target.file)), { recursive: true })
    const text = target.kind === "file" ? target.text : addHooks("", target).text
    writeFileSync(join(app, target.file), text)
  }

  const bridge = await startBridge(app)
  bridge.setAppPort(1)
  const { run, port, token } = bridge
  writeDiscovery(app, { v: 1, run, port, token, pid: process.pid })
  const events = []
  // What the hooks deliver, as seen by the bridge.
  const page = new WebSocket(`ws://127.0.0.1:${port}/v1/live?run=${run}`, {
    origin: "http://localhost:1",
  })
  page.on("message", (data) => events.push(JSON.parse(String(data))))
  await new Promise((done) => page.once("open", done))

  const model = await scriptedModel(agent.answer(app))
  const [command, args, env] = agent.start(app, home, model.url)
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ORCA|OPENCODE|CODEX)/.test(name)),
  )
  const child = spawn("sandbox-exec", ["-p", SANDBOX, command, ...args], {
    cwd: app,
    // Some agents believe PWD more than the folder they are started in.
    env: { ...clean, HOME: home, PWD: app, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let output = ""
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => (output += part))
  const timer = setTimeout(() => child.kill("SIGKILL"), 25_000)
  const status = await new Promise((done) => child.once("close", done))
  clearTimeout(timer)
  await new Promise((done) => setTimeout(done, 900))

  const changed = readFileSync(join(app, "app/page.tsx"), "utf8") === EDITED
  const change = events.find((event) => event.type === "change")
  const late = events.find((event) => event.type === "owner")
  const owner = change?.notice.owner ?? late?.owner ?? null
  const ok = changed && owner === (agent.owner ?? id)
  failed ||= !ok
  console.log(
    `${id} ${found.stdout.trim().split("\n")[0]}: ${ok ? "ok" : "FAILED"}, exit ${status}, ` +
      `file ${changed ? "edited" : "not edited"}, owner ${owner}` +
      `${change?.notice.owner ? " known at once" : ""}, ${model.asked.length} model requests`,
  )
  if (!ok || process.env.VERBOSE) {
    console.log(output.slice(-3000))
    for (const { url, body } of model.asked.slice(0, 6)) console.log(url, body.length)
  }
  page.close()
  model.server.close()
  removeDiscovery(app, run)
  await bridge.close()
}
if (process.env.KEEP) console.log(work)
else rmSync(work, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
