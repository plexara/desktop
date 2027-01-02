# Plexara Desktop

The desktop app for [Plexara](https://plexara.io), for macOS, Windows and Linux. It gives your organization's Plexara a place of its own on your computer, and tells you when something needs you, also when its window is closed.

> [!IMPORTANT]
> **Status: an early version.** It has no signature of Apple or Microsoft yet, so you have to allow it on macOS and Windows after you download it: [how to install it](docs/installing.md). On macOS it does not update itself until then.

## Contents

- [Why a desktop app](#why-a-desktop-app)
- [What it does](#what-it-does)
- [Setting it up](#setting-it-up)
- [Signing in](#signing-in)
- [Notifications](#notifications)
- [For administrators](#for-administrators)
- [How it works](#how-it-works)
- [Security](#security)
- [Privacy](#privacy)
- [Development](#development)
- [Releases and updates](#releases-and-updates)
- [Contributing](#contributing)
- [Getting help](#getting-help)
- [License](#license)

## Why a desktop app

Plexara is where your team talks, plans its projects, and works with its data and its assistants. That is something to have open all day. In a browser it is one tab among many: it gets lost, it gets closed, and then you do not see that somebody is waiting for your answer.

Plexara Desktop shows the same portal your browser does, and adds what a browser tab cannot do well:

- **It is always there.** One icon, one window, one place to look, apart from everything else you have open.
- **You do not miss a message.** It counts what is unread and notifies you, also while its window is closed.
- **You stay signed in,** and it can start with your computer.

## What it does

- **Native notifications** that open the right page when you click them.
- **An unread count** on the app's icon.
- **Goes on when you close its window,** and starts when you sign in to your computer, if you want that.
- **Stays signed in,** for as long as your organization allows.
- **Signs in through your own browser,** so your password manager, passkeys and security keys work as they always do.
- **Back and Forward,** as in a browser, for when a link took you away from what you were doing.
- **Set up with a link or an address.** Press the button on the setup page your organization gives you, or type the address of your Plexara.
- **Updates itself,** with releases that this project signed. On macOS from the first version with Apple's signature on.
- **Takes more than one Plexara,** if you work with several organizations. Each has a tab with its own unread count and keys, such as **⌘1** or **Ctrl+1**, and its own cookies and storage. Being signed in to one gives nothing to another. With one Plexara there are no tabs, only its name.

## Setting it up

1. Open the setup page your organization gave you. It is at `/portal/desktop` on your Plexara address, for example `https://data.example.com/portal/desktop`.
2. Download and install the app. You have to allow it on macOS and Windows: [how to install it](docs/installing.md).
3. Go back to the page and press **Set up the app**. Your browser asks whether to open Plexara Desktop. Allow it.
4. The app shows the name and address of the system. Check that the address is the one you expect, and confirm.
5. Sign in when your browser opens the sign-in page.

You can also type the address of your Plexara in the app, or paste the address of any page of it. To rename or remove it, click its name at the top of the window. Removing it signs you out on this computer and deletes what the app stored for it.

To go back to the page you were on, press the arrow at the top left of the window, **⌘[** on macOS or **Alt+←** on Windows and Linux, or the button on the side of your mouse.

A link to another page of the same Plexara opens in the same place, also one that would open a new tab in a browser. To open it in a window of its own, hold **⌘** on macOS or **Ctrl** on Windows and Linux, and click it. Links to other sites open in your browser.

### More than one Plexara

To add another, choose **Add a System…** in the menu under the name at the top, or press the button on its setup page. Each then has a tab, and **+** beside the tabs adds the next. To rename, move or remove a tab, right-click it.

## Signing in

The app never asks for your password. It opens your organization's sign-in page in your default browser. When you have signed in, the browser asks you to confirm and returns you to the app. If you are already signed in with your organization in that browser, you usually only confirm.

Your organization decides how long you stay signed in. If your computer is lost, open Plexara in a browser and remove the computer under **Your settings > Desktop app**.

## Notifications

The app goes on when you close its window, so that it can count and notify. To bring the window back, click the app's icon in the Dock on macOS, or beside the clock on Windows and Linux. On Windows and Linux, the menu of that icon has **Quit**. Until you add a system there, the app ends with its window.

To have the app start when you sign in to your computer, choose **Start at Login**: on macOS in the menu **Plexara Desktop**, elsewhere in the menu of the icon beside the clock.

Some Linux desktops show no such icon. There the menu under the name at the top, or of a tab, has both, and starting the app again brings the window back.

Notifications use your operating system's own settings, including Do Not Disturb and Focus. What you are notified about is chosen in Plexara, in your settings for each system.

If none appear, check that notifications are allowed for Plexara Desktop:

| System | Where |
|---|---|
| macOS | System Settings > Notifications > Plexara Desktop |
| Windows | Settings > System > Notifications > Plexara Desktop |
| Linux | The notification settings of your desktop environment |

## For administrators

### Requirements

- A Plexara platform of version 1.202.0 or later, with `portal.desktop.enabled` set ([how](https://mcp-data-platform.txn2.com/server/desktop-app/)). The app says so when a system is too old for it.
- The portal served over HTTPS with a certificate the computer trusts.
- Browser sign-in through an OpenID Connect provider, such as Keycloak.

### Giving it to people

Send people your setup page, `https://<your Plexara address>/portal/desktop`. It needs no sign-in, contains no secret and gives nobody access.

The button on that page opens a link of this form:

```text
plexara://connect?v=1&url=https%3A%2F%2Fdata.example.com&name=ACME
```

| Part | Meaning |
|---|---|
| `v` | Version of the link format |
| `url` | The address of the portal: `https`, without a path |
| `name` | The name the tab starts with. People can change it |

The app always asks the person to confirm before it adds a system.

### Network

The app connects to the Plexara systems a person has added, and to GitHub for updates. It shows the logo that a system names, from the address it names. Pages of the portal load what they load in a browser. The app follows the operating system's proxy settings.

## How it works

Plexara Desktop is an [Electron](https://www.electronjs.org) app written in TypeScript. It contains no copy of the portal: each tab loads the portal from its own system, so an upgrade of the platform is there at once.

```mermaid
flowchart TB
    subgraph app["Plexara Desktop"]
        main["Main process<br/>systems, sign-in, notifications, updates"]
        tabs["Tab bar<br/>the app's own page"]
        a["View: system A<br/>own storage"]
        b["View: system B<br/>own storage"]
        main --- tabs
        main --- a
        main --- b
    end
    browser["Your browser"]
    a -->|HTTPS| pa["Plexara A"]
    b -->|HTTPS| pb["Plexara B"]
    main -->|opens sign-in| browser
    browser -->|"plexara:// link"| main
```

### Sign-in

The sign-in follows the practice for native apps in [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252), with [PKCE](https://www.rfc-editor.org/rfc/rfc7636):

```mermaid
sequenceDiagram
    participant App as Plexara Desktop
    participant Browser as Your browser
    participant Plexara
    participant IdP as Identity provider
    App->>Browser: open the sign-in address, with a challenge
    Browser->>Plexara: start
    Plexara->>IdP: sign in
    IdP-->>Plexara: signed in
    Plexara-->>Browser: ask to confirm
    Browser-->>App: plexara://auth with a one-time code
    App->>Plexara: code and the secret behind the challenge
    Plexara-->>App: a session for this computer
```

Another program that caught the `plexara://auth` link could not use it: the code works once, and only with a secret that never leaves the app.

### The page and the app

A portal page gets one small interface, `window.plexaraDesktop`. With it the page can set its unread count, show a notification and learn that it was clicked, and ask for a new session or a sign-in. It cannot read files, run programs or learn about other systems. The interface and the links are a versioned contract with the platform, described in [#3720](https://github.com/txn2/mcp-data-platform/issues/3720).

## Security

The app shows web pages from systems it does not control, so it treats them as untrusted:

- Pages run in Chromium's sandbox, without Node.js and with context isolation.
- The interface above is given only to the portal's own top-level page, at the exact address that was added. Embedded content, such as a report somebody made, does not get it.
- A notification always begins with the name of the system it came from, and a click opens a page of that system only.
- A tab stays on its own system. Links to other places open in your browser, and only web and mail addresses are opened.
- Only HTTPS is accepted, and there is no way to ignore a certificate error.
- Permissions such as camera, microphone and location are refused unless the app has a use for them.
- Credentials are encrypted with the operating system's key store. Where no key store is available, they are kept only until the app closes.
- What the updater reads is signed with a key of this project, and an update with a wrong signature is not installed. The packages have no signature of Apple or Microsoft yet. Each has an attestation that says from which source it was built.

### Reporting a vulnerability

Please do not open a public issue. Write to [support@plexara.io](mailto:support@plexara.io) with "Security" in the subject, and include the version, the operating system and the steps to reproduce it. [SECURITY.md](SECURITY.md) says what happens then.

## Privacy

The app sends no usage data, analytics or crash reports to anybody. It keeps on your computer the systems you added, their names and order, the size of the window, your sign-ins, the ordinary cache of a web page, and a number that the updater makes and the app does not send. Removing a system deletes what belongs to it.

## Development

What is left before version 1.0 is in [issue #1](https://github.com/plexara/desktop/issues/1).

You need [Node.js](https://nodejs.org) 26. The exact version the builds use is in `.node-version`.

```sh
git clone https://github.com/plexara/desktop.git
cd desktop
make setup
npm start
```

`make setup` installs the dependencies, Electron, and a hook that runs `make verify` before each push.

| Command | What it does |
|---|---|
| `npm start` | Builds the app and runs it |
| `npm run try` | The same, with two systems that stand in for Plexara, to add and sign in to |
| `npm run try -- https://data.example.com` | The same, with a real system that has no support for the app yet |
| `make verify` | The gate: every check below and more. It takes two to four minutes, opens windows and needs Docker |
| `make help` | Lists each check, to run one by itself, such as `make lint` |
| `npm run format` | Formats the code |
| `npm test` | Unit tests, with coverage |
| `npm run test:app` | Builds the app and tests it while it runs |
| `npm run package` | Makes unsigned packages for your operating system in `release/`, for Intel and Arm |
| `npm run test:package` | Tests the app that `npm run package` made |

On Linux, building the `.rpm` needs `rpmbuild`, from the package `rpm` or `rpm-build`. Ubuntu 23.10 and later stop Electron's sandbox when it runs from this folder. Allow it once, and do not turn the sandbox off:

```sh
sudo scripts/allow-sandbox.sh
```

| Part | Choice |
|---|---|
| Runtime | Electron, on a supported major version |
| Language | TypeScript, in strict mode |
| Unit tests | Vitest |
| Tests of the running app | Playwright, against a stand-in for a Plexara system |
| Packages | electron-builder |
| Updates | electron-updater, from GitHub Releases |
| Builds | GitHub Actions, on macOS, Windows and Linux |

A Plexara system is not needed for development. The stand-in in `test/stand-in/` answers the parts of the platform the app talks to, sign-in included.

[docs/architecture.md](docs/architecture.md) says how the code is arranged, [docs/threat-model.md](docs/threat-model.md) what it defends against, [docs/memory.md](docs/memory.md) how much memory it needs, and [docs/releasing.md](docs/releasing.md) how a release is made.

## Releases and updates

Releases are published on [GitHub Releases](https://github.com/plexara/desktop/releases) and follow [semantic versioning](https://semver.org).

| System | Packages |
|---|---|
| macOS, Apple silicon and Intel | `.dmg` |
| Windows, x64 and Arm | installer |
| Linux, x64 and Arm | AppImage, `.deb`, `.rpm` |

The packages for macOS and Windows will be signed, and notarized by Apple, as soon as the project has the certificates. [docs/installing.md](docs/installing.md) says what to do until then.

Except on macOS, which needs Apple's signature for it, the app looks for a new version when it starts and every four hours, loads it, and installs it when you quit. **Restart to Update** in its menu does it at once. A `.deb` or `.rpm` is installed only that way, because Linux asks for a password. An update without the signature of this project is refused on every system.

The name of a file has no version, for example `plexara-desktop-mac-arm64.dmg`, so that a setup page can link to the newest one.

Electron publishes a new major version every eight weeks and supports the latest three. The app stays on a supported one, so security fixes in Chromium reach people soon after they are out.

## Contributing

Issues and pull requests are welcome, and [CONTRIBUTING.md](CONTRIBUTING.md) says how. For anything larger than a small fix, open an issue first so the approach can be agreed before you spend time on it.

- Something wrong or missing in the app belongs here.
- Something wrong in a page of the portal, which also happens in a browser, belongs in [txn2/mcp-data-platform](https://github.com/txn2/mcp-data-platform/issues).
- Leave out names, addresses and screenshots of private systems. This repository is public.

Contributions are accepted under the project's license, as section 5 of it says.

## Getting help

- Questions and bugs: [GitHub issues](https://github.com/plexara/desktop/issues)
- Your account or access: the administrator of your Plexara system
- Plexara: [plexara.io](https://plexara.io)

## License

[Apache License 2.0](LICENSE). The license covers the code. As section 6 says, it gives no right to use the Plexara name or logo, so a changed version you distribute needs a name and an icon of its own.
