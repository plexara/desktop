# Architecture

What the app does is in the [README](../README.md), and what it defends against is in the [threat model](threat-model.md). This page says how the code is arranged. Parts that are not built yet name their milestone in [issue #1](https://github.com/plexara/desktop/issues/1).

## Processes

| Part | Runs in | Trust |
|---|---|---|
| Main process, `src/main/` | Node.js inside Electron | All rights of the person who runs it. It holds every decision |
| The app's own page, `src/page/` | A sandboxed renderer | Ours, but it gets no more than it needs |
| A portal, one view for each system (milestone 2) | A sandboxed renderer with its own storage | None |

The app contains no copy of the portal. Each view loads it from its own system.

## Files

| File | Purpose |
|---|---|
| `src/main/main.ts` | Starts the app: one instance, the window, the menu |
| `src/main/app-page.ts` | Serves the app's own page at `plexara-desktop://app/` from a fixed list of files, with a content security policy |
| `src/main/confine.ts` | Refuses permissions, downloads, navigation, redirects, new windows and `<webview>` for every session and page the app creates |
| `src/page/` | The app's own page. It has no script yet |
| `scripts/build.ts` | Bundles the main process with esbuild and copies the page, into `dist/` |
| `Makefile`, `scripts/step.sh` | The gate, `make verify`, and how one step of it runs |
| `electron-builder.yml` | Packages and fuses |
| `test/unit/` | Vitest, without Electron |
| `test/app/` | Playwright, with the built app running |
| `test/package/` | Playwright, with the packaged app |

## Choices

**Refuse first.** `confine.ts` listens for every session and page as it is created. A page added later therefore starts with nothing, and the code that adds it gives it what it needs.

**Two schemes.** `plexara:` will be registered with the operating system (milestone 2), and anybody can then open such a link. `plexara-desktop:` exists only inside the app and serves its page. `file:` is not used, because it would give a page more rights than a web page has.

**The main process is one bundle.** Libraries are built into `dist/main.js`, so a package contains no `node_modules`, and what it contains can be read in one place. Everything in `package.json` is therefore a development dependency.

**Two ways to test the app.** Playwright starts Electron with a debugger that the fuses of a package turn off. So `test/app` tests behavior in the built app, and `test/package` checks the fuses of the packaged one and that it starts and shows its page.

**Two versions of Node.js.** `.node-version` is the one that runs the tools. The app runs on the one inside Electron, which `@types/node` and the `target` in `scripts/build.ts` follow.
