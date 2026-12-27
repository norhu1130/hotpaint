# Development

`npm run demo` opens a page with one button per kind of change. A button edits a real source file of a temporary copy of the playground and sends the hook events Claude Code would send. It needs no Claude session, so it shows the cues and says nothing about a real session.

```sh
npm install
npx playwright install chromium
npm run typecheck
npm run lint
npm test
npm run test:e2e
```

`npm run test:quick` runs the unit tests and the browser tests of the cues, for the time between two changes. Before a commit, `npm run test:commit` runs the static checks, the unit tests and those browser tests in Chromium that the changed files can affect: all of them after a change of `src/server`, `src/shared`, `src/cli` or `src/hooks`.

`npm run test:all` is for a release, as it takes about 20 minutes on a Mac with eight cores. What fails in one browser or version only shows there: all browser tests in Chromium, those of the cues in WebKit and Firefox and with Next.js 15.3, those of Vite with versions 6 and 7, and the timing. It uses half of the cores and keeps its logs in `evidence/test-all`. Leave the computer to it: other heavy work delays the dev servers until an edit counts as lost. Tests keep no trace unless you add `--trace=on` to `npx playwright test`. Name some to run only those, as in `npm run test:all -- webkit vite6`.

The browser tests pack the real tarball, install it into disposable copies of `playground/next-app`, and edit source files on disk. `tests/traces` holds sessions of Claude Code as they really went, recorded with `node scripts/record-live.mjs`, and `tests/e2e/traces.spec.ts` replays them. Set `HOTPAINT_BROWSER=chrome` to use installed Chrome, or `webkit` or `firefox` for those of Playwright. Their Claude events are synthetic; `node scripts/record-live.mjs --check` runs real Claude Code sessions against the current build, and `--check --hidden` does so with the tab hidden meanwhile.

`npm run build && node scripts/check-agents.mjs` runs the Codex, Gemini and OpenCode command lines that are installed on a Mac against a scripted model, without an account. They run in a sandbox without internet. It shows that they run the hooks, not what a real model does.

`node scripts/record-demo.mjs` records `evidence/demo-saas.gif`. It edits the landing page of an invented company, `playground/saas`, in a temporary copy of the playground, with the same kind of hook events as `npm run demo`. It needs ffmpeg. The picture in the README comes from a recording of a real Claude Code session instead.

The other folders in `playground` are the apps of `tests/e2e/vite.spec.ts` and `tests/e2e/frameworks.spec.ts`. `HOTPAINT_VITE=6` and `HOTPAINT_NEXT=15.3` test with another version. `tests/e2e/random.spec.ts` mixes edits with hidden tabs, reloads, lost connections, clicks and scrolls in an order made from a number, and fails when an edit ends without a word. `HOTPAINT_SEEDS=100-200` tries other numbers. Give runs at the same time a `TMPDIR` and an `--output` of their own. The apps of a run take gigabytes in the temporary folder and are removed when it ends; `KEEP=1` leaves them there.

`.github/workflows/ci.yml` runs these checks on Linux for every pull request. Started by hand, or by a tag, it runs them on macOS as well. A tag such as `v1.0.0` publishes that version to npm after they pass, with `publish.yml` as the trusted publisher.

[ARCHITECTURE.md](ARCHITECTURE.md) says how the parts fit together, and [EVENT_PROTOCOL.md](EVENT_PROTOCOL.md) what they tell each other. [COVERAGE.md](COVERAGE.md) lists which HTML elements and CSS properties are noticed; regenerate it with `node scripts/coverage.mjs`.

The guides for users are at [hotpaint.dev/docs](https://hotpaint.dev/docs) and not in this repository.
