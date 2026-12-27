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

`npm run test:quick` runs the unit tests and the browser tests of the cues, for the time between two changes. After a change of `src/runtime`, `src/server` or `src/cli`, run everything.

The browser tests pack the real tarball, install it into disposable copies of `playground/next-app`, and edit source files on disk. `tests/traces` holds sessions of Claude Code as they really went, recorded with `node scripts/record-live.mjs`, and `tests/e2e/traces.spec.ts` replays them. Set `HOTPAINT_BROWSER=chrome` to use installed Chrome, or `webkit` or `firefox` for those of Playwright. Their Claude events are synthetic; `node scripts/record-live.mjs --check` runs real Claude Code sessions against the current build, and `--check --hidden` does so with the tab hidden meanwhile.

`npm run build && node scripts/check-agents.mjs` runs the Codex, Gemini and OpenCode command lines that are installed on a Mac against a scripted model, without an account. They run in a sandbox without internet. It shows that they run the hooks, not what a real model does.

`node scripts/record-demo.mjs` records `evidence/demo-saas.gif`. It edits the landing page of an invented company, `playground/saas`, in a temporary copy of the playground, with the same kind of hook events as `npm run demo`. It needs ffmpeg. The picture in the README comes from a recording of a real Claude Code session instead.

The other folders in `playground` are the apps of `tests/e2e/vite.spec.ts` and `tests/e2e/frameworks.spec.ts`. `HOTPAINT_VITE=6` and `HOTPAINT_NEXT=15.3` test with another version. Give runs at the same time a `TMPDIR` and an `--output` of their own.

`.github/workflows/ci.yml` runs these checks on Linux and macOS. A tag such as `v1.0.0` publishes that version to npm after they pass, with `publish.yml` as the trusted publisher.

[ARCHITECTURE.md](ARCHITECTURE.md) says how the parts fit together, and [EVENT_PROTOCOL.md](EVENT_PROTOCOL.md) what they tell each other. [COVERAGE.md](COVERAGE.md) lists which HTML elements and CSS properties are noticed; regenerate it with `node scripts/coverage.mjs`.

The guides for users are at [hotpaint.dev/docs](https://hotpaint.dev/docs) and not in this repository.
