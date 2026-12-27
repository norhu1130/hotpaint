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

/** Pointers of different agents have to be told apart on a light and on a dark page. */
const COLORS: Record<string, string> = {
  claude: "#FF5C35",
  codex: "#10A37F",
  cursor: "#52525B",
  gemini: "#4C7DFF",
  antigravity: "#E0448F",
  copilot: "#9B51E0",
  devin: "#06AED4",
  opencode: "#E8A400",
}
const OTHERS = ["#65A30D", "#DC2626", "#92603A"]

const AGENT = /^[A-Za-z0-9][\w.-]{0,23}$/

/** `user` is the developer and never the name of an agent. */
export const isAgent = (value: unknown): value is string =>
  typeof value === "string" && AGENT.test(value) && value !== "user"

/** An agent that is not listed always gets the same one of a few other colors. */
export function colorOf(agent: string) {
  if (Object.hasOwn(COLORS, agent)) return COLORS[agent]!
  let sum = 0
  for (let i = 0; i < agent.length; i++) sum += agent.charCodeAt(i)
  return OTHERS[sum % OTHERS.length]!
}

export const nameOf = (agent: string) =>
  Object.hasOwn(NAMES, agent) ? NAMES[agent]! : agent[0]!.toUpperCase() + agent.slice(1)
