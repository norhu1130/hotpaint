/** What went wrong, also when something else than an error was thrown. */
export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)
