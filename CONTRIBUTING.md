# Contributing

Bug reports help most when they say what you asked your agent to do, what you saw, and what `npx hotpaint doctor` prints. For a larger change, open an issue first, so that nobody works for nothing.

```sh
npm install
npx playwright install chromium
npm run demo
```

The demo opens a page where you can try every kind of change without an agent. Before a pull request, run `npm run typecheck`, `npm run lint`, `npm test` and the browser tests of the part you changed.

- [Development](contributing/DEVELOPMENT.md): the tests and the scripts
- [Architecture](contributing/ARCHITECTURE.md): the parts, and the rules that hold everywhere
- [Event protocol](contributing/EVENT_PROTOCOL.md): what the hook, the server and the page tell each other
- [Coverage](contributing/COVERAGE.md): which elements and CSS properties are noticed

A fix comes with a test that fails without it. Never include prompts, code of others or secrets in a test or an issue.
