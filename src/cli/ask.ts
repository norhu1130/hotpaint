import { confirm, isCancel, multiselect } from "@clack/prompts"
import { titleOf, type Target } from "./agents"

/**
 * Only a person at a terminal can answer. One without a size, as some containers and scripts
 * have, cannot show a question: drawing it there never ends.
 */
export const canAsk = () =>
  process.stdin.isTTY && process.stdout.isTTY && process.stdout.columns > 0 && !process.env.CI

/** Null when the user gave up. */
export async function askAgents(offered: Target[], checked: Target[]): Promise<Target[] | null> {
  const answer = await multiselect({
    message: "Which agents do you use here?",
    options: offered.map((target) => ({
      value: target.id,
      label: titleOf(target),
      hint: target.file,
    })),
    initialValues: checked.map(({ id }) => id),
    required: false,
    maxItems: 10,
  })
  return isCancel(answer) ? null : offered.filter(({ id }) => answer.includes(id))
}

export async function askToApply(): Promise<boolean> {
  return (await confirm({ message: "Make these changes?" })) === true
}
