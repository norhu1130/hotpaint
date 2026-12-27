<p align="center">
  <img src=".github/assets/cursor.svg" alt="" width="56" />
</p>

<h1 align="center">Hotpaint</h1>

<p align="center"><strong>Watch your AI design.</strong></p>

<p align="center">
  Your agent says it's done. But what changed on the page?<br />
  Hotpaint puts your agent's cursor into your running web app.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-you-see">What you see</a> ·
  <a href="#agents">Agents</a> ·
  <a href="https://hotpaint.dev/docs/reference/privacy">Privacy</a> ·
  <a href="https://hotpaint.dev/docs/reference/troubleshooting">Troubleshooting</a>
</p>

<p align="center">
  <img src=".github/assets/session.gif" alt="After the words Now you can watch, a cursor labeled Claude works on the landing page of a made-up product: it rewrites the heading, changes the button, drags a panel aside, colors a bar and adds a suggestion" width="100%" />
</p>

<p align="center">
  <sub>A real Claude Code session, with the waiting cut. The opening words are an animation.</sub>
</p>

<p align="center">
  Works with <strong>Claude Code</strong>, <strong>Codex</strong>, <strong>Gemini CLI</strong>, <strong>OpenCode</strong> and <a href="#agents">more</a>.
</p>

## Quick start

In the folder of your app:

```sh
npx hotpaint init
npm run dev
```

Then ask your agent to change a heading, and watch the page.

Or let your agent set it up. Paste this line into it:

```text
Read https://hotpaint.dev/setup.md and set up Hotpaint in this project.
```

It looks at the project, asks what it cannot know, shows what will change, and waits for your yes. [What the agent reads](https://hotpaint.dev/setup.md)

Works with **Next.js**, **Nuxt**, **SvelteKit**, **React Router**, and **React, Vue, Svelte, Solid and Preact** with Vite.

`init` shows every change before it makes one. `npm exec -- hotpaint remove` takes them out again. [What `init` does](https://hotpaint.dev/docs/reference/installation)

## What you see

- **Text** is selected and retyped.
- **Elements that move** are carried from the old place to the new one.
- **Colors, spacing, sizes and layouts** change under the cursor, with a note such as `padding 8px → 24px`.
- **Several changes at once** get a cursor each.
- **Edits you missed** in another tab wait for you, ready to replay.

Your app stays interactive the whole time. Click, type or scroll, and the animation gets out of your way. Click the Hotpaint button to pause it, or the one next to it to change the speed.

The cursor replays changes that your agent has already made. It does not show what the agent is thinking.

## Review a branch

```sh
npx hotpaint review main --pages /,/pricing
```

This runs your app as it was on `main` next to how it is now, compares the pages, and writes a report: an animation that turns the old version into the new one, a numbered list of the changes, and both pictures. It works with two running addresses as well, whatever they are built with. [How to review](https://hotpaint.dev/docs/guides/review), also [in every pull request](https://hotpaint.dev/docs/guides/pull-requests)

## Agents

| Agent                                                     | Tested with                    |
| --------------------------------------------------------- | ------------------------------ |
| Claude Code                                               | Real sessions                  |
| Codex, OpenCode, Gemini CLI, Antigravity CLI, Copilot CLI | The real CLI with a real model |
| Cursor, Devin, Windsurf                                   | Documented hook formats only   |
| Aider and other command line agents                       | Start them with `hotpaint run` |

`init` finds the agents on your computer. Some, like Codex, ask you to trust the hooks first. [Agent setup](https://hotpaint.dev/docs/guides/agents)

## Private by design

Everything stays on your machine. There is no telemetry, and production builds contain no Hotpaint code. [What Hotpaint reads and keeps](https://hotpaint.dev/docs/reference/privacy)

## Good to know

- Hotpaint needs Next.js 15.3 to 16, Nuxt 4, or Vite 6 to 8. It is tested on macOS and Linux, not yet on Windows.
- It tells whose edit it is by time. If you save a file while your agent is working, your change can carry the agent's name.
- It stays off in browsers that a program controls, so an agent that checks its work on a screenshot sees the finished page.
- It animates what is in view. When it cannot tell what changed, you get a plain outline or nothing.

[All known limits](https://hotpaint.dev/docs/reference/limits)

## Something not working?

Run `npx hotpaint doctor` with the dev server running, or see [Troubleshooting](https://hotpaint.dev/docs/reference/troubleshooting).

To work on Hotpaint itself, see [Contributing](CONTRIBUTING.md).

## License

[MIT](LICENSE)
