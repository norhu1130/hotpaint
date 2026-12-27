import { deliver, findApps } from "./deliver"
import { reduceHook } from "./reduce"

const STDIN_LIMIT = 16 * 1024 * 1024
const DEADLINE = 1500
/** These read an answer from every hook. An empty object leaves everything as it is. */
const EXPECT_JSON = new Set(["gemini", "antigravity"])

// The name follows the script, or comes first when the script was given with `node -e`.
const agent = process.argv.slice(1).find((part) => /^[a-z]{3,24}$/.test(part)) ?? "claude"

// Hooks must never slow down, fail or steer the agent: no decision and always exit 0.
let answered = false
const quit = () => {
  if (!answered && EXPECT_JSON.has(agent)) process.stdout.write("{}")
  answered = true
  process.exit(0)
}
process.on("uncaughtException", quit)
process.on("unhandledRejection", quit)
setTimeout(quit, DEADLINE).unref()

async function main() {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > STDIN_LIMIT) return
    chunks.push(chunk)
  }
  const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
    cwd?: unknown
    workspace_roots?: unknown
    workspacePaths?: unknown
  }
  const { env } = process
  const paths = [payload.cwd, payload.workspace_roots, payload.workspacePaths].flat()
  const apps = findApps([
    env.CLAUDE_PROJECT_DIR,
    env.CURSOR_PROJECT_DIR,
    env.GEMINI_PROJECT_DIR,
    env.DEVIN_PROJECT_DIR,
    ...paths.filter((path): path is string => typeof path === "string"),
    process.cwd(),
  ])
  // The time this process began is the closest it gets to when the tool began or ended.
  const now = performance.timeOrigin
  await Promise.all(
    apps.map(async ({ root, discovery }) => {
      try {
        const event = reduceHook(payload, { ...discovery, root, now, agent, env })
        if (event) await deliver(discovery, event)
      } catch {
        // The other apps still have to hear of it.
      }
    }),
  )
}

void main().then(quit, quit)
