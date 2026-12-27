# Contributing

Thank you for helping. Bug reports, support for more agents and frameworks, and fixes are all welcome.

## Report a problem

[Open an issue](https://github.com/norhu1130/hotpaint/issues/new/choose) and say what you asked your agent to do, what you saw, and what `npx hotpaint doctor` prints. A security problem goes [in private](SECURITY.md) instead.

## Change the code

You need Node.js 22 or newer and a Mac or Linux.

```sh
git clone https://github.com/norhu1130/hotpaint.git
cd hotpaint
npm install
npx playwright install chromium
npm run demo
```

The demo opens a page where you can try every kind of change without an agent. The first start takes about a minute.

For a larger change, open an issue first, so we can agree on it before you spend time. Then:

1. Make the change, with a test that fails without it.
2. Run `npm run test:commit`. It checks the format, the types and the lint rules, and runs the unit tests and those browser tests that your uncommitted files can affect.
3. Open a pull request against `master`, and say what somebody saw before and sees now. A picture or a recording helps.

The title of a pull request becomes the message of its commit. It follows [Conventional Commits](https://www.conventionalcommits.org), such as `fix(overlay): keep the lines of a removed item`. The scope is the folder in `src`, and can be left out. Name the branch the same way, such as `fix/removed-item`.

Changes written with an AI agent are welcome. Read them yourself first, and say what you checked.

## Add an agent

1. Add its name and color to `src/shared/agents.ts`, and its hook file to `src/cli/agents.ts`.
2. If its events have names or fields of their own, add them to `src/hooks/reduce.ts`.
3. Cover both in `tests/unit/agents.test.ts` and `tests/unit/reduce.test.ts`, with the format from its documentation, and link that in the pull request.

Say whether you tried it with the real program. The README tells the two apart. An agent without hooks already works with `hotpaint run`.

## Add a framework

What runs on Vite often needs no more than a small app in `playground` and a test in `tests/e2e/vite.spec.ts` or `tests/e2e/frameworks.spec.ts`. Anything else starts in `src/cli/frameworks.ts`, which says how `init` sets it up and how `remove` takes that out again.

## Find your way

- [Architecture](../docs/ARCHITECTURE.md): the parts, and the rules that hold everywhere
- [Development](../docs/DEVELOPMENT.md): the tests and the scripts
- [Event protocol](../docs/EVENT_PROTOCOL.md): what the hook, the server and the page tell each other
- [Coverage](../docs/COVERAGE.md): which elements and CSS properties are noticed

The guides for users are at [hotpaint.dev/docs](https://hotpaint.dev/docs) and not in this repository. If your change makes one of them wrong, say so in the pull request.

Never include prompts, code of others or secrets in a test or an issue. Contributions are under the [MIT license](../LICENSE).
