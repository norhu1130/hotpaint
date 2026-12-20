# Hotpaint

**Watch your AI design in real time.**

Hotpaint shows where Claude Code changes your running Next.js app. When Claude edits a heading, an orange cursor selects it and reveals the new text. When a button moves, the cursor carries it from its old position to the new one. Colors, borders, spacing, fonts, rotation, new layouts and added or removed elements each get a cue of their own, and a small note next to the name says what changed. When one edit changes several places, each place gets its own cursor at the same time. Your app stays fully interactive.

The cursor is a visualization of changes that already happened. It is not a recording of input, and it does not show what Claude is thinking.

> **Status:** local release candidate 0.1.0. The package is not published on npm, so install it from a tarball as shown below.

## Install

In your Next.js app:

```sh
npm exec --package /path/to/hotpaint-0.1.0.tgz -- hotpaint init --from /path/to/hotpaint-0.1.0.tgz
npm run dev
```

Add `--dry-run` to see every change first. Open the URL that Next.js prints. A small "Hotpaint · Connected" button appears in the bottom right corner. Use Claude Code in the same folder and ask it to change a heading.

`init` does four things and prints them as a diff:

| Change                                            | Where                                |
| ------------------------------------------------- | ------------------------------------ |
| Adds the dev dependency                           | `package.json`                       |
| Puts `hotpaint dev --` before `next dev`          | `package.json`                       |
| Adds a marked, development-only import            | `instrumentation-client.ts` or `.js` |
| Adds three project hooks for Edit, Write and Bash | `.claude/settings.local.json`        |

Running `init` again changes nothing. If your setup is not supported, it stops before writing and prints manual steps.

## Use

| Button text  | Meaning                                                                  |
| ------------ | ------------------------------------------------------------------------ |
| Connected    | Claude's edits are shown with its name                                   |
| DOM only     | No connection to Claude Code. Changes get a plain outline without a name |
| Reconnecting | The dev server was restarted or stopped                                  |
| Paused       | Motion is off                                                            |

- Click the button, or focus it and press Enter, to pause or resume. The choice is remembered per origin.
- Escape, or any click, key press or scroll, ends a running animation.
- With "reduce motion" turned on in your system, changes get a still outline.

When it is unclear which element Claude changed, Hotpaint shows a plain outline or nothing at all. It cannot always tell: see the known limits.

## Remove

Stop the dev server, then:

```sh
npm exec -- hotpaint remove
```

This undoes only what `init` added. If you edited one of those parts, it is left in place and listed.

## Privacy

Everything stays on your machine. There is no telemetry.

The hook reads Claude Code's Edit, Write and Bash events and passes on only this: a phase, the tool name, a time, how long a shell command ran, and scrambled identifiers for the session, operation and file. For an Edit that replaces a single piece of visible text, it also passes that old text (200 characters at most) so the right element can be found. A shell command counts only if it names a UI file and changed it. New text, file contents, commands, prompts and file paths are never passed on. Events go to a server on `127.0.0.1`. Sending one requires a private key. The server passes them on only to a page that presents your app's origin and the identifier of the current run. Both are also available to other programs on your machine, so a local program could read these events. Nothing is saved.

Production builds contain no Hotpaint code.

## Support

Tested on macOS (Apple silicon) with:

|              | Version                                    |
| ------------ | ------------------------------------------ |
| Next.js      | 16.5.3, App Router, Turbopack              |
| React        | 19.3.1                                     |
| Node.js      | 22.24.0                                    |
| npm          | 10.9.9                                     |
| Browser      | Chrome 159, Playwright Chromium and WebKit |
| Tailwind CSS | 4.3                                        |

Not supported: the Pages Router, other Next.js versions, other package managers, HTTPS dev servers. Not tested: Windows, Linux, `next dev --webpack`, Firefox.

Known limits:

- Only elements inside the visible part of the page are followed, up to 200 at a time.
- Form fields, editable text and live regions are never read or animated.
- Text that wraps, contains nested elements, or uses joined scripts such as Arabic gets an outline instead of typing.
- Elements on images, gradients or translucent backgrounds move as an outline, without a copy.
- Edits made by a shell command are missed when the command does not name the file, or keeps running for more than 30 seconds after the edit. A command reports only when it ends, so its edit gets a still outline at that moment and is not replayed.
- While the browser tab is hidden, for example behind the terminal, nothing is animated. When you come back, the places Claude changed meanwhile get a still outline. Changes the app made by itself in that time can be among them.
- When one edit changes more than six places, such as a redesign of the whole page, six of them get an outline without a name.
- One edit can be shown in up to six places. Larger ones get a plain outline on a few of them.
- A number that changed by itself in the last three seconds is treated as a counter and skipped.
- Anything that changed four times in ten seconds, or three times in a minute, without Claude is treated as the page's own activity and skipped until it rests. This covers text, images, colors, positions and elements that come and go. Changes you make by hand count too, so an edit by Claude right after three quick ones of your own can be missed. Until that rhythm has been seen, such a change can still get Claude's name.
- Added and removed elements get an outline only while an edit of Claude is being shown.
- A box without text is followed only when it has a background, border or shadow. A layout or gap change on a plain wrapper is shown through its children, and only when four or more of them moved.
- Gradients, filters, masks and similar paint cannot be redrawn in their old state. They get a line that sweeps across the element, which can also happen when the element looks the same as before.
- `picture`, `ruby` and the `html` element are not followed. Everything inside an `svg` counts as one drawing.
- If Claude makes a change while you are clicking, typing or scrolling, it may be skipped.
- A change the page makes by itself within about 3.5 seconds of a Claude edit, such as data that finishes loading, can be shown with Claude's name.

## Troubleshooting

**The button says "DOM only".** Start the app with `npm run dev`, not `npx next dev`. Check that the dev script begins with `hotpaint dev --`.

**Connected, but Claude's edits are not shown.** Start Claude Code in the app's own folder. Run `/hooks` there to check that the Hotpaint entries are listed, and restart the session if they are not. Hooks do not run when `disableAllHooks` is set.

**"Hotpaint is already running for this project."** Another dev server for this folder is still open. Stop it first.

## Development

```sh
npm install
npx playwright install chromium
npm run typecheck
npm test
npm run test:e2e
```

The browser tests pack the real tarball, install it into disposable copies of `playground/next-app`, and edit source files on disk. Set `HOTPAINT_BROWSER=chrome` to use installed Chrome. Their Claude events are synthetic; `node scripts/live-check.mjs` is the check with a real Claude Code session.

Specifications live in `docs/`. Start with `docs/PROGRESS.md` for results and open items, and `docs/TASKS.md` for the task ledger. `docs/COVERAGE.md` lists which HTML elements and CSS properties are noticed; regenerate it with `node scripts/coverage.mjs`.
