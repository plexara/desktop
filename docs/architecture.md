# Architecture

What the app does is in the [README](../README.md), and what it defends against is in the [threat model](threat-model.md). This page says how the code is arranged. Parts that are not built yet name their milestone in [issue #1](https://github.com/plexara/desktop/issues/1).

## Processes

| Part | Runs in | Trust |
|---|---|---|
| Main process, `src/main/` | Node.js inside Electron | All rights of the person who runs it. It holds every decision |
| The app's own page, `src/page/` | A sandboxed renderer | Ours, but it gets no more than it needs |
| A portal, one view for each system, and its second windows | A sandboxed renderer with its own storage | None |

The app contains no copy of the portal. Each view loads it from its own system.

## Files

| File | Purpose |
|---|---|
| `src/main/main.ts` | Starts the app: one instance, the links that come in, the key store |
| `src/main/shell.ts` | The window: its tabs, which one shows, what is about to be added, and the messages of the app's own page |
| `src/main/tab.ts` | One system: its page, its renewals, its count, and what shows in its place while there is none |
| `src/main/sign-in.ts` | The sign-in of this computer at one system, with PKCE, its renewal and its end |
| `src/main/portal-messages.ts` | Hears what the page of a portal asks, and refuses what it cannot read |
| `src/main/alerts.ts` | The notifications of one system |
| `src/main/badge.ts`, `src/main/tray.ts` | The count on the icon of the app, and the icon beside the clock |
| `src/main/login-item.ts` | Whether the app starts at login |
| `src/main/find-updates.ts`, `src/main/updates.ts`, `src/main/release-key.ts` | Whether this package gets updates, how it does, and the key that they have to be signed with |
| `src/main/shell-state.ts`, `src/main/actions.ts` | What the main process tells the app's own page, and what it takes from it |
| `src/main/spelling.ts` | Has macOS check only English, where that is the only language of the computer |
| `src/main/links.ts`, `src/main/external.ts` | Read the addresses that come in and go out |
| `src/main/text.ts` | Makes a text from outside safe to show |
| `src/main/answer.ts` | Reads what a server answers, up to a limit |
| `src/main/branding.ts`, `src/main/draw-logo.ts` | Find the logo of a system, and make a bitmap of it away from the app's own page |
| `src/main/page-end.ts` | Ends a page, with or without a question about unsaved work |
| `src/main/check-system.ts` | Asks an address whether it is a Plexara that this app can use |
| `src/main/systems.ts`, `src/main/vault.ts`, `src/main/place.ts` | What is kept: the systems, their encrypted credentials, the place of the window. `file.ts` writes them whole |
| `src/main/menus.ts` | The menus |
| `src/main/app-page.ts` | Serves the app's own page at `plexara-desktop://app/` from a fixed list of files, with a content security policy |
| `src/main/confine.ts` | Refuses permissions, downloads, navigation, redirects, new windows and `<webview>` for every session and page the app creates, and holds the few things a system is given |
| `src/page/` | The app's own page: the tab bar and the screens. `preload.ts` gives it two functions |
| `src/page/portal-preload.ts` | Gives the page of a portal `window.plexaraDesktop` |
| `src/shared/` | The types of the messages between the pages and the main process |
| `scripts/build.ts` | Bundles the main process, the preloads and the page's script with esbuild, into `dist/` |
| `Makefile`, `scripts/step.sh`, `scripts/verified.sh` | The gate, `make verify`, how one step of it runs, and the record of the files it passed on |
| `assets/` | The mark of Plexara as plexara.io publishes it, and the app icons made of it |
| `scripts/try.ts`, `scripts/try-sign-in.ts` | `npm run try`: the app with stand-ins, or with a stand-in before a real portal |
| `scripts/memory.ts` | Measures the memory for [memory.md](memory.md) |
| `electron-builder.yml` | Packages and fuses |
| `scripts/package-release.ts`, `scripts/sign-release.ts` | What a release has on top: the signatures of its packages where there is a certificate, and the one that the updater wants |
| `scripts/check-electron.ts` | Whether Electron still supports the version the app has |
| `test/unit/` | Vitest, without Electron |
| `test/stand-in/` | A server that stands in for a Plexara, with the contract of the platform |
| `test/app/` | Playwright, with the built app running |
| `test/package/` | Playwright, with the packaged app |

## Choices

**Refuse first.** `confine.ts` listens for every session and page as it is created. A page added later therefore starts with nothing, and the code that adds it gives it what it needs.

**Two schemes.** `plexara:` is registered with the operating system, and anybody can open such a link. On macOS and Linux the package registers it, on Windows the app does when it starts. Only a packaged app does this, so `npm start` leaves the links of the computer alone. `plexara-desktop:` exists only inside the app and serves its page. `file:` is not used, because it would give a page more rights than a web page has.

**The main process decides, the page draws.** The app's own page gets the whole state each time it changes and sends back what the person pressed. It decides nothing, so there is one place to look for what happens.

**One view for each system, always there.** The page of a system lies over the app's own page, below the tab bar, and is hidden while a screen shows. It goes on running when another tab is active or the window is closed, so it can count and notify. [memory.md](memory.md) says what that costs.

**Back is the history of the page in sight.** Chromium keeps it for each page, and the app keeps none of its own. The tab bar learns only whether there is a way back and forward. A page that ended with its sign-in takes its history with it.

**The app goes on without its window.** Only **Quit** ends it, and on Windows and Linux the window does too while there is no system. On macOS it is in the Dock then. Windows and Linux have an icon beside the clock, and starting the app again brings the window back everywhere.

**The page of a portal has its own preload.** It belongs to the session of the system and names the addresses it is for, `/portal/` at the exact origin. The sign-in pages, the public pages of shares and the stored files are there too, and it leaves them out itself. So a second window has it, and a frame, another page of the system or the app's own page does not. The preload keeps messages few and small. The main process decides about each one, because a page that has taken over its process can send what it likes.

**A notification opens in the page that is there.** The app hands its path to the page, which keeps what the person has open. When the page has no callback, or there is no page, the app loads the path. The tab keeps it until a page has loaded, also while the system does not answer or the person signs in.

**A link opens where it is.** The portal has links that ask for a new tab, which the app does not have inside a system. One to a page of the same system opens in the page that has it, and Back returns from there. A second window is for a click with a key held, and for a page that asks for a window with a size. Other addresses go to the browser. The main process only has the page go there, so the rules for every other link apply. If it opened the address itself, Electron would tell the page that the person had just clicked in it.

**A page ends with its sign-in.** When the person signs out or the system refuses, the tab ends its page and its second windows, and makes an empty page. So nothing of the system goes on behind the sign-in screen, and nothing can store something after the rest was deleted.

**The app asks before it ends.** Each page with unsaved work may ask, as when a browser closes a tab. If the person stays, the tabs whose page has ended open again.

**The cookie is renewed ahead of time.** It lasts 15 minutes, and the app gets a new one every ten and when the computer wakes up. When the portal asks for its sign-in page all the same, the app stops that, renews, and opens the page again. Only a refusal shows the sign-in screen, and only the person opens the browser. `renewSession` and `signIn` of the page go the same way.

**A sign-out names the computer.** The app sends its credential to `/portal/auth/desktop/end`, which works also when the cookie has ended. Only 204 says so. After any other answer, as from a system that is busy or a server on the way, the app signs out with the cookie at `/portal/auth/logout`.

**An update is checked three times.** `electron-updater` reads `latest*.yml` from the newest release. `updates.ts` takes it only with the signature of the release key, so that this holds on Linux too, where a package has no signature that the updater knows. Then the updater compares the checksum of the file, and macOS and Windows the signature of the package, when the installed version has one. Only a package of a release has the file `app-update.yml`. Every other build leaves itself alone.

**An update never cuts anything off.** It is installed after the app has ended in order: pages with unsaved work asked, and the sign-ins are stored. Where that takes an administrator's password, as for `.deb` and `.rpm`, it waits until the person chooses **Restart to Update**.

**The main process is one bundle.** Libraries are built into `dist/main.js`, so a package contains no `node_modules`, and what it contains can be read in one place. Everything in `package.json` is therefore a development dependency.

**Two ways to test the app.** Playwright starts Electron with a debugger that the fuses of a package turn off. So `test/app` tests behavior in the built app, and `test/package` checks the fuses of the packaged one and that it starts and shows its page.

**Two versions of Node.js.** `.node-version` is the one that runs the tools. The app runs on the one inside Electron, which `@types/node` and the `target` in `scripts/build.ts` follow.
