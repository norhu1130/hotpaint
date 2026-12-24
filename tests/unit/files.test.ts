import { expect, test } from "vitest"
import { kindOf } from "../../src/server/files"

test("translations and articles can be on the page, settings and notes cannot", () => {
  for (const file of ["messages/en.json", "content/post.md", "app/page.tsx"])
    expect(kindOf(file), file).toBe("markup")
  expect(kindOf("app/globals.css")).toBe("style")
  for (const file of ["package.json", "tsconfig.app.json", "opencode.json", "AGENTS.md", "a.png"])
    expect(kindOf(file), file).toBeNull()
})
