import { expect, test } from "vitest"
import { kindOf } from "../../src/server/files"

test("translations and articles can be on the page, settings and notes cannot", () => {
  for (const file of ["messages/en.json", "locales/ko.yml", "content/post.md", "app/page.tsx"])
    expect(kindOf(file), file).toBe("markup")
  for (const file of ["home.html", "app/views/home/index.html.erb", "home.blade.php", "a.jinja2"])
    expect(kindOf(file), file).toBe("markup")
  expect(kindOf("app/Models/User.php")).toBeNull()
  expect(kindOf("app/globals.css")).toBe("style")
  for (const file of [
    "package.json",
    "tsconfig.app.json",
    "opencode.json",
    "pnpm-lock.yaml",
    "compose.dev.yml",
    "AGENTS.md",
    "a.png",
  ])
    expect(kindOf(file), file).toBeNull()
})
