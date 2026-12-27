# Development

You need Node.js 22 or newer and a Mac or Linux. The package itself runs from Node.js 20.9.

```sh
npm install
npx playwright install chromium
```

## See a change

`npm run demo` opens a page with one button per kind of change. A button edits a real source file in a temporary copy of the playground and sends the hook events that Claude Code would send. No agent runs, so the demo shows the cues and says nothing about a real session.

## Tests

| Command               | What it runs                                                                                                               | When                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `npm test`            | The unit tests                                                                                                             | Any time              |
| `npm run test:quick`  | The unit tests and the browser tests of the cues                                                                           | Between two changes   |
| `npm run test:commit` | The format, the types, the lint rules, the unit tests, and the browser tests in Chromium that uncommitted files can affect | Before a pull request |
| `npm run test:e2e`    | All browser tests in Chromium, then the timing                                                                             | When in doubt         |
| `npm run test:all`    | All browsers and framework versions                                                                                        | Before a release      |

`test:commit` runs all browser tests after a change of `src/server`, `src/shared`, `src/cli` or `src/hooks`.

`test:all` takes about 20 minutes on a Mac with eight cores and uses half of them. It covers all browser tests in Chromium, those of the cues in WebKit and Firefox and with Next.js 15.3, those of Vite with versions 6 and 7, and the timing. Its logs are in `test-results/all`. Name some parts to run only those, as in `npm run test:all -- webkit vite6`. Leave the computer to it: other heavy work delays the dev servers until an edit counts as lost.

### What the browser tests do

They pack the real tarball, install it into disposable copies of the apps in `playground`, and edit source files on disk. The events of the agent are made by the tests, except in `tests/e2e/traces.spec.ts`, which replays real sessions of Claude Code from `tests/traces`.

`tests/e2e/random.spec.ts` mixes edits with hidden tabs, reloads, lost connections, clicks and scrolls in an order made from a number, and fails when an edit is neither shown nor reported.

### Options

| Option                                      | Effect                                        |
| ------------------------------------------- | --------------------------------------------- |
| `HOTPAINT_BROWSER=chrome`                   | Installed Chrome. Also `webkit` or `firefox`  |
| `HOTPAINT_NEXT=15.3`, `HOTPAINT_VITE=6`     | Another version of the framework              |
| `HOTPAINT_SEEDS=100-200`                    | Other orders for the random test              |
| `KEEP=1`                                    | Keeps the apps of a run, which take gigabytes |
| `npx playwright test --trace=on`            | Records a trace of every test                 |
| `TMPDIR` and `--output`, different for each | Needed for two runs at the same time          |

## Real agents

- `node scripts/record-live.mjs --check` runs real Claude Code sessions against the current build, and uses your account. Add `--hidden` to hide the tab meanwhile. Without `--check` it records new files for `tests/traces`.
- `npm run build && node scripts/check-agents.mjs` runs the Codex, Gemini and OpenCode command lines that are installed on a Mac against a scripted model, in a sandbox without internet. It shows that they run the hooks, not what a real model does.

## Generated files

- `node scripts/coverage.mjs` writes [COVERAGE.md](COVERAGE.md).
- `node scripts/record-demo.mjs` records a demo with the page in `playground/saas`. It needs ffmpeg. The picture in the README is not from there but from a real Claude Code session.

## Continuous integration and releases

`.github/workflows/ci.yml` runs the checks on Linux for every pull request, and on macOS too when it is started by hand or by a tag. A pull request that changes the playground, the review or the action also gets a visual review, made by Hotpaint itself.

A tag such as `v1.0.0` publishes that version to npm after the checks pass and a maintainer has approved it. A version such as `1.1.0-rc.1` goes under the tag `next`.
