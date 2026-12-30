# Rules for agents

Read these before you change anything:

- `README.md` is the specification of behavior.
- [Issue #1](https://github.com/plexara/desktop/issues/1) has the decisions, the milestones and the contract with the platform.
- `docs/architecture.md` says where things are, and `docs/threat-model.md` what they defend against.

## Commands

| Command | Use |
|---|---|
| `npm ci` | Install exactly what the lock file names |
| `npm run verify` | Format, lint, types, unit tests and the running app. It has to pass before a commit |
| `npx vitest run test/unit/confine.test.ts` | One unit test file |
| `npm run build && npx playwright test --project=app -g "permissions"` | One test of the running app |
| `npm run package && npm run test:package` | The packaged app. Run it after a change to `electron-builder.yml`, to Electron or to the start of the app |

`npm run build` empties `dist/` first, so do not run two commands that build at the same time.

## Rules

- **This repository is public.** No names, addresses, screenshots or details of real systems or customers, in code, tests, commits, issues or pull requests. Use ACME and `example.com`.
- **Every page is hostile,** the portal included, because it shows content that people made. So is every `plexara://` link. Parse first, and refuse what is not expected.
- **Do not weaken a protection to make something work:** sandbox, context isolation, the content security policy, the fuses, certificate checks, or a refusal in `src/main/confine.ts`. Give one page the one thing it needs, and test that others do not get it.
- **Update the threat model first** when a change touches links, sign-in, storage, or what a page can reach.
- **No code, verifier, credential or cookie** in a log, an error or a test's output. No telemetry.
- **Do not build around the platform contract.** If it does not work for the app, say so in [txn2/mcp-data-platform#3720](https://github.com/txn2/mcp-data-platform/issues/3720).
- **A feature that would help in a browser too** belongs in the portal, not here.
- Test with hostile input, and check that a new test fails without the change it is for.
- Dependencies are pinned to exact versions, and install scripts do not run (`.npmrc`). Add one only when it saves more than it costs, and say why in the pull request.
- Actions are pinned to a commit, with the version in a comment. Each job names the permissions it needs.
- Code copied from another project keeps its notices.
