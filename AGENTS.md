# Rules for agents

Read these before you change anything:

- `README.md` is the specification of behavior.
- [Issue #1](https://github.com/plexara/desktop/issues/1) has the decisions, the milestones and the contract with the platform.
- `docs/architecture.md` says where things are, and `docs/threat-model.md` what they defend against.

## Commands

| Command | Use |
|---|---|
| `make setup` | Dependencies, and the hook that runs `make verify` before a push |
| `make verify` | The gate. One line for each step that passes, the whole output of each that fails, also in `build/verify/` |
| `make lint`, `make unit`, `make app`, ... | One step of it. `make help` lists them |
| `npx vitest run test/unit/confine.test.ts` | One unit test file |
| `npm run build && npx playwright test --project=app -g "permissions"` | One test of the running app |

The build empties `dist/` first, so do not run two commands that build at the same time.

## From a change to main

Nobody reads the code before it is merged. The gates and the review below take that place, so they are not optional and an agent does not go around them.

1. Work on a branch. Run the tests of what you change while you work.
2. Run `make verify` when the work is done. A failure is explained and fixed, not run again until it passes.
3. Have the whole diff reviewed by an agent that did not write it, for correctness and as an attacker. Name every change to the `Makefile`, `.github/`, `.githooks/`, `scripts/` and the settings of the tools, because a pull request is judged by its own copy of the gate. Fix what it finds, or write in the pull request why it is not a problem.
4. Open the pull request. Say what you verified and how, and what you did not.
5. When every check is green, squash and merge. Never merge with a check that failed, is missing or was skipped, and never use an administrator's rights to do it.

These wait for the maintainer: mockups before a new screen is built, a change to what the README promises or to a decision in issue #1, a release, and anything that weakens a gate. That includes lowering a limit, removing a rule or a check, skipping a test, `SKIP`-like switches and `git push --no-verify`.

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
