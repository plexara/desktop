# Contributing

Issues and pull requests are welcome. By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md).

## Before you start

- For anything larger than a small fix, open an issue first, so the approach can be agreed before you spend time on it.
- Something wrong in a page of the portal, which also happens in a browser, belongs in [txn2/mcp-data-platform](https://github.com/txn2/mcp-data-platform/issues).
- A vulnerability does not go in an issue. See [SECURITY.md](SECURITY.md).
- This repository is public. Leave out names, addresses and screenshots of private systems. Use ACME and `example.com` in examples and tests.

## Making a change

1. Set up the project as the [Development section](README.md#development) of the README says.
2. Make a branch from `main`.
3. Write the change and its tests. A test should fail without the change.
4. Run `npm run verify`.
5. Open a pull request against `main`. Its title follows [Conventional Commits](https://www.conventionalcommits.org), for example `feat: rename a tab` or `fix: keep the window on a screen that exists`.

Update the documents in the same pull request: the README when the app behaves differently, `docs/threat-model.md` when a change touches links, sign-in, storage or what a page can reach, and `CHANGELOG.md` when a person who uses the app would notice.

A pull request is merged when the checks pass on macOS, Windows and Linux and a [code owner](.github/CODEOWNERS) approves it.

## Dependencies

Versions are exact, and install scripts do not run. The `overrides` in `package.json` replace build tools with known vulnerabilities that electron-builder still asks for. Remove an override when electron-builder no longer needs it.

TypeScript stays on version 6 until typescript-eslint supports version 7.

## License

Contributions are accepted under the [Apache License 2.0](LICENSE), as section 5 of it says.
