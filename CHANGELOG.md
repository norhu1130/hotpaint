# Changelog

## 1.0.0-rc.1

The first public version, to try before 1.0.0.

- Shows the edits of coding agents in the running app: text is retyped, elements move from the old place to the new one, and colors, spacing and sizes change under a cursor with the name of the agent and a color of its own.
- Keeps edits that you missed in a hidden tab, out of view or on another page, and replays them. When it cannot find an edit, it says so.
- `hotpaint init` sets up Next.js 15.3 to 16, Nuxt 4 and apps with Vite 6 to 8, and `hotpaint remove` removes what it added and lists anything you edited since.
- Hooks for Claude Code, Codex, Gemini CLI, OpenCode, Antigravity CLI, Copilot CLI, Cursor, Devin and Windsurf. `hotpaint run` names any other command line agent.
- `hotpaint review` compares two versions of an app in a report, and a GitHub Action does so for every pull request.
