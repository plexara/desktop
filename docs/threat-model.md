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
| A page uses the camera, the location, a USB device and so on | Every permission is refused, in every session. Only two are given, to the exact origin of a system in its own session: writing text to the clipboard, and filling the screen | Built |
| A page puts a harmful file on the computer | The person is asked where to save each file, and the app never opens one | Built |
| A page goes somewhere else and imitates a sign-in | Navigation, redirects, new windows and `<webview>` are refused unless a view allows them. A view, and a second window of the same system, stay on the system's exact origin, redirects included. Other addresses open in the browser | Built |
| A page has the app open a dangerous address, such as `file:` or the scheme of another program | `shell.openExternal` gets only `https:`, `http:` and `mailto:`, after parsing | Built |
| A page opens many addresses in the browser | It can, as in a browser that allows pop-ups. They are ordinary pages there | Accepted |
| Content in a frame uses `window.plexaraDesktop` | The preload runs in the top frame only. Each message is checked again in the main process: top frame, exact origin of the tab, path under `/portal/` | 4 |
| A page speaks for another system | A message belongs to the view it came from. It never names a system | 4 |
| `notify` opens something else when clicked | It takes a path, which is resolved against the system's origin and refused if the origin changes | 4 |
| `notify` imitates another system or the app | A notification always names the system it came from. Its text is only text, with a limit on length and number | 4 |
| A page imitates the app's own screens | The tab bar is outside the page, and a page cannot draw over it, except while it fills the screen. A second window is always an ordinary one with a frame and the name of its system: the page does not choose its title, size, place or kind | Built |
| A page stops the app or fills the screen | `alert`, `confirm` and `prompt` do nothing, because one of them stops every tab. A system has ten second windows at most. When the person chose to stay on a page, it cannot ask again for three seconds. A page that hangs is ended by force, so it delays the end of the app by some seconds and does not prevent it | Built |
| A page or a system learns who the person is from a certificate of the computer | None is given, to anybody. A system that needs one does not work in the app | Built |
| Something else speaks to the main process as the tab bar | A message counts only from the top frame of the app's own page at its exact address, and is parsed. A page of a system has no preload and no way to send one | Built |
| One system reads the storage of another | Each has its own session partition. Signing out, removing the system, and a sign-in that the system refuses end all its pages first, and no page can open another one meanwhile. The first two then delete everything stored for it, the cache included | Built |
| The memory of a page is written to the disk when the app ends it by force | macOS and Linux get a signal that no program can catch and that leaves no copy. A page that crashes by itself is up to the settings of the computer, as in a browser | Built |
| A system answers with more than the app can hold | What the main process reads has a limit, counted after unpacking: 64 KB, and a megabyte for a logo | Built |
| Script gets into the app's own page | It is served from a fixed list of files with `default-src 'none'`. Names from outside are set as text | Built |
| The logo that a system names attacks the app | It is asked for without cookies or redirects, over HTTPS or from the system itself, up to a megabyte, and only as an image. A page of its own, in a process and a storage of its own, turns it into a bitmap of 192 pixels at most, within five seconds, or is ended. So an image that takes for ever to draw, or attacks what draws it, does not reach the tab bar | Built |
| A system has the app ask addresses inside the person's network for its logo | It can, over HTTPS, as every web page can. It does not learn the answer | Accepted |
| Windows ends the app when the computer shuts down | Electron tells the app too late to wait for anything. Files are written whole or not at all, but a renewal that runs in that moment can cost the sign-in, and unsaved work is not asked about | Accepted |

## Links

Anybody can make the person's computer open a `plexara://` link. It is hostile until it is parsed.

| Threat | Defense | State |
|---|---|---|
| A link adds an attacker's system | The person confirms. The address is the prominent part, because the sender chooses the name. A name in other letters is shown in its `xn--` form. Nothing is asked of the address before that | Built |
| An address that misleads or reaches inside | `https` only, no user name or password, no path, a limit on length. Loopback `http` works only in development builds | Built |
| A link changes a system that is there | It opens the tab and changes nothing | Built |
| Many links, to tire the person or fill the screen | One confirmation at a time. More are dropped | Built |
| An `auth` link signs the person in as the attacker | The app ignores a `state` it did not make, that was used, or that is late. The state belongs to one system, and the link's `url` has to match it | Built |
| Another program catches the `auth` link | The code works once, and only with the PKCE verifier, which never leaves the main process | Built |

## Sign-in and storage

| Threat | Defense | State |
|---|---|---|
| The renewal credential is read from the disk | Encrypted with `safeStorage`. On Linux without a key store it stays in memory | Built |
| Cookies are read from the disk | The fuse for cookie encryption. On Linux without a key store this does not protect them, and the cookie lasts 15 minutes | Fuse built |
| A stolen renewal credential | Each use replaces it, and the server ends the session when an old one is used | Built, and the server |
| A page gets the renewal credential | Only the main process has it. `renewSession` answers yes or no | Built, `renewSession` in 4 |
| Secrets in a log or an error | Neither has codes, verifiers, credentials, cookies or full sign-in addresses | Built |
| Somebody on the network | HTTPS with the operating system's trust. A certificate error cannot be passed | Built |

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
