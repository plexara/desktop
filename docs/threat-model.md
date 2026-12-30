# Threat model

This is written before the code it covers, and changes with it. The column **State** says whether a defense is built, or in which milestone of [issue #1](https://github.com/plexara/desktop/issues/1) it comes. The server's side of the sign-in is in [txn2/mcp-data-platform#3720](https://github.com/txn2/mcp-data-platform/issues/3720).

## What is worth protecting

- The session of each system: a cookie that lasts 15 minutes, and a renewal credential that lasts for weeks.
- What a person can see and do in each system.
- The computer: its files, its programs, its camera and microphone.
- The separation of systems. One system must not learn that another is there.

## Who may attack

- **Somebody who makes content in a system,** such as an HTML report that others open in the portal.
- **A system that is hostile or was taken over.** A person may have added it in good faith.
- **Somebody who sends links,** by mail or on a web page.
- **Another program on the computer** that registers `plexara://` or opens such links.
- **Somebody on the network.**
- **Somebody who changes a package or a dependency** on its way to the person.

## What is outside

- A program that runs as the same person, or as an administrator. It can read the screen, the keyboard and the memory of the app, and it can start the app with Chromium's debugging switches. The key store and the fuses make this harder and do not prevent it.
- A computer that is unlocked in somebody else's hands. The person removes it under **Your settings > Desktop app**, and it is signed out within 15 minutes.
- The portal and the identity provider themselves.

## Pages

| Threat | Defense | State |
|---|---|---|
| A page runs programs or reads files | Chromium's sandbox, context isolation, no Node.js, in every renderer | Built |
| A page uses the camera, the location, a USB device and so on | Every permission is refused, in every session | Built |
| A page goes somewhere else and imitates a sign-in | Navigation, redirects, new windows and `<webview>` are refused unless a view allows them. A view stays on its system's exact origin, redirects included. Other addresses open in the browser | Refusal built, views in 2 |
| A page has the app open a dangerous address, such as `file:` or the scheme of another program | `shell.openExternal` gets only `https:`, `http:` and `mailto:`, after parsing | 2 |
| Content in a frame uses `window.plexaraDesktop` | The preload runs in the top frame only. Each message is checked again in the main process: top frame, exact origin of the tab, path under `/portal/` | 4 |
| A page speaks for another system | A message belongs to the view it came from. It never names a system | 4 |
| `notify` opens something else when clicked | It takes a path, which is resolved against the system's origin and refused if the origin changes | 4 |
| `notify` imitates another system or the app | A notification always names the system it came from. Its text is only text, with a limit on length and number | 4 |
| A page imitates the app's own screens | The tab bar is outside the page, and a page cannot draw over it | 2 |
| One system reads the storage of another | Each has its own session partition. Removing the system clears it | 2 |
| Script gets into the app's own page | It is served from a fixed list of files with `default-src 'none'`. Names from outside are set as text | Policy built, names in 2 |

## Links

Anybody can make the person's computer open a `plexara://` link. It is hostile until it is parsed.

| Threat | Defense | State |
|---|---|---|
| A link adds an attacker's system | The person confirms. The address is the prominent part, because the sender chooses the name. A name in other letters is shown in its `xn--` form | 2 |
| An address that misleads or reaches inside | `https` only, no user name or password, no path, a limit on length. Loopback `http` works only in development builds | 2 |
| A link changes a system that is there | It opens the tab and changes nothing | 2 |
| Many links, to tire the person or fill the screen | One confirmation at a time. More are dropped | 2 |
| An `auth` link signs the person in as the attacker | The app ignores a `state` it did not make, that was used, or that is late. The state belongs to one system, and the link's `url` has to match it | 3 |
| Another program catches the `auth` link | The code works once, and only with the PKCE verifier, which never leaves the main process | 3 |

## Sign-in and storage

| Threat | Defense | State |
|---|---|---|
| The renewal credential is read from the disk | Encrypted with `safeStorage`. On Linux without a key store it stays in memory | 3 |
| Cookies are read from the disk | The fuse for cookie encryption. On Linux without a key store this does not protect them, and the cookie lasts 15 minutes | Fuse built |
| A stolen renewal credential | Each use replaces it, and the server ends the session when an old one is used | 3, server |
| A page gets the renewal credential | Only the main process has it. `renewSession` answers yes or no | 3 |
| Secrets in a log or an error | Neither has codes, verifiers, credentials, cookies or full sign-in addresses | 3 |
| Somebody on the network | HTTPS with the operating system's trust. A certificate error cannot be passed | 2 |

## Packages and supply chain

| Threat | Defense | State |
|---|---|---|
| The installed app is used to run other code | Fuses, listed below | Built |
| The app's files are changed after installing | ASAR integrity on macOS and Windows. Electron does not have it on Linux, where `.deb` and `.rpm` install files only an administrator can change | Built |
| A harmful package from npm | Exact versions with a lock file that may only point at the npm registry's own address for each package, no install scripts, a week's wait before a new version, a dependency review for each pull request | Built |
| A change that weakens a protection is merged unseen | Lint refuses the options that turn one off, tests of the running and the packaged app, and a branch rule that needs every check | Built |
| A change to the gate itself is merged unseen | The checks run the Makefile, the workflows and the settings of the pull request they judge, so they cannot catch this. Only the review by another agent does, and CodeQL's rule, which GitHub holds | Accepted |
| A harmful GitHub Action | Actions pinned to a commit, the least permissions for each job, no secrets in the checks | Built |
| A changed release or update | Signed packages from a protected environment, checksums and provenance | 5 |
| Holes in an old Chromium | A supported Electron version, checked on a schedule | 5 |

### Fuses

`test/package` reads these from the finished app. It fails when a new version of Electron adds one, so that somebody decides on it.

| Fuse | State | Why |
|---|---|---|
| `runAsNode` | Off | Otherwise the signed app runs any script |
| `nodeOptions` | Off | Otherwise `NODE_OPTIONS` puts code into it |
| `nodeCliInspect` | Off | Otherwise `--inspect` opens a debugger in the main process |
| `cookieEncryption` | On | See above |
| `embeddedAsarIntegrityValidation` | On | See above |
| `onlyLoadAppFromAsar` | On | Otherwise a folder beside the archive is loaded in its place, unchecked |
| `grantFileProtocolExtraPrivileges` | Off | `file:` is not used |
| `loadBrowserProcessSpecificV8Snapshot` | Off | The app has no snapshot of its own |
| `wasmTrapHandlers` | On, the default | Turning it off makes WebAssembly slower and protects nothing here |

## Open questions

- **Updates on Linux.** The README says that an update with a wrong signature is not installed. macOS and Windows check the signature of the package. What `electron-updater` checks on Linux has to be looked at in milestone 5, and either the check is added or the README changes.
- **Downloads.** The portal exports files. Milestone 2 has to say where they are saved. The app must not open one by itself. Until then every download is refused.
