# Working on Hotpaint with a coding agent

- Read [CONTRIBUTING.md](.github/CONTRIBUTING.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before a change. The rules in the second hold everywhere.
- `src/runtime` and `src/overlay` run in the page. Keep them free of Node modules and of the internals of React.
- A change of a message between the hook, the server and the page also changes [docs/EVENT_PROTOCOL.md](docs/EVENT_PROTOCOL.md) and its tests.
- A fix has a test that fails without it. Run `npm run test:commit` before you say that something works, and report what you did not check. Types that pass say nothing about what is seen.
- Test in the copies that the tests make. Do not run `init` in this repository or in the home folder, and do not start another agent from a test.
- Do not add telemetry. Do not print prompts, file contents, secrets or absolute paths.
- Do not commit, push or publish unless you are asked to.
