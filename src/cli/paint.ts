type Output = Pick<NodeJS.WriteStream, "isTTY">

/** Color is for people: not for files, pipes and those who turned it off. */
export function hasColor(output: Output = process.stdout, env = process.env): boolean {
  if (env.NO_COLOR) return false
  if (env.FORCE_COLOR !== undefined) return !["", "0", "false"].includes(env.FORCE_COLOR)
  return output.isTTY && env.TERM !== "dumb"
}

const style = (begin: number, end: number) => (text: string) =>
  text !== "" && hasColor() ? `\u001b[${begin}m${text}\u001b[${end}m` : text

export const bold = style(1, 22)
export const dim = style(2, 22)
export const red = style(31, 39)
export const green = style(32, 39)
export const yellow = style(33, 39)
export const cyan = style(36, 39)

/** Text with what is to be typed, which stands between backticks, in a color of its own. */
export const withCode = (text: string, rest = (part: string) => part) =>
  text
    .split(/(`[^`]+`)/)
    .map((part) => (/^`.+`$/.test(part) ? cyan(part) : rest(part)))
    .join("")
