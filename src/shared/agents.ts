/** Names on the tag. An agent that is not listed is shown by the name it was given. */
const NAMES: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  gemini: "Gemini",
  antigravity: "Antigravity",
  copilot: "Copilot",
  devin: "Devin",
  opencode: "OpenCode",
}

const AGENT = /^[A-Za-z0-9][\w.-]{0,23}$/

/** `user` is the developer and never the name of an agent. */
export const isAgent = (value: unknown): value is string =>
  typeof value === "string" && AGENT.test(value) && value !== "user"

export const nameOf = (agent: string) =>
  Object.hasOwn(NAMES, agent) ? NAMES[agent]! : agent[0]!.toUpperCase() + agent.slice(1)
