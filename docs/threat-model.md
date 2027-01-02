# Threat model

This is written before the code it covers, and changes with it. The column **State** says whether a defense is built, or in which milestone of [issue #1](https://github.com/plexara/desktop/issues/1) it comes. **#10** is the work of [issue #10](https://github.com/plexara/desktop/issues/10), and nothing of it is built. The server's side of the sign-in is in [txn2/mcp-data-platform#3720](https://github.com/txn2/mcp-data-platform/issues/3720).

## What is worth protecting

- The session of each system: a cookie that lasts 15 minutes, and a renewal credential that lasts for weeks.
- What a person can see and do in each system.
- The computer: its files, its programs, its camera and microphone.
- The separation of systems. One system must not learn that another is there.
- With #10, what runs in the terminals, what was typed there, and the sign-ins that agents keep on the computer.

## Who may attack

- **Somebody who makes content in a system,** such as an HTML report that others open in the portal.
- **A system that is hostile or was taken over.** A person may have added it in good faith.
- **Somebody who sends links,** by mail or on a web page.
- **Another program on the computer** that registers `plexara://` or opens such links.
- **Somebody who writes in a project,** such as a message or a page, to steer the agent of a teammate who lets it read that.
- **A program in a terminal,** which may be an agent that was steered, or something it loaded.
- **Somebody on the network.**
- **Somebody who changes a package or a dependency** on its way to the person.

## What is outside

- A program that runs as the same person outside of the sandbox of a terminal, or as an administrator. It can read the screen, the keyboard and the memory of the app, and it can start the app with Chromium's debugging switches. The key store and the fuses make this harder and do not prevent it.
- A computer that is unlocked in somebody else's hands. The person removes it under **Your settings > Desktop app**, and it is signed out within 15 minutes.
- The portal and the identity provider themselves.

## Pages

| Threat | Defense | State |
|---|---|---|
| A page runs programs or reads files | Chromium's sandbox, context isolation, no Node.js, in every renderer | Built |
| The app runs without the sandbox, because the system does not let it have one | Electron ends by itself then. The start script of an AppImage turns the sandbox off in place of that, as on Ubuntu 23.10 and later. The app does not start with it off, and names the packages that work there | Built |
| A page uses the camera, the location, a USB device and so on | Every permission is refused, in every session. Only two are given, to the exact origin of a system in its own session: writing text to the clipboard, and filling the screen | Built |
| A page puts a harmful file on the computer | The person is asked where to save each file, and the app never opens one | Built |
| A page goes somewhere else and imitates a sign-in | Navigation, redirects, new windows and `<webview>` are refused unless a view allows them. A view, and a second window of the same system, stay on the system's exact origin, redirects included. Other addresses open in the browser | Built |
| A page has the app open a dangerous address, such as `file:` or the scheme of another program | `shell.openExternal` gets only `https:`, `http:` and `mailto:`, after parsing | Built |
| A page opens many addresses in the browser | It can, as in a browser that allows pop-ups. They are ordinary pages there | Accepted |
| Content in a frame, or a page outside the portal, uses `window.plexaraDesktop` | The preload runs in the top frame only, and only at the system's exact origin on a page of the portal. That is a path under `/portal/`, without the sign-in pages, the public pages of a share in `/portal/view/` and the stored files in `/portal/refs/`. Each message is checked again in the main process: top frame, exact origin of the tab, page of the portal. A page that the system puts in a sandbox has the address and not the origin, so it gets nothing | Built |
| A frame with the portal's own origin uses the interface of the page around it | It can, as it can do everything else in that page. So can a public page of a share that has that origin, through a window of the portal that it opens. The portal shows what people made in frames without that origin, and keeps stored files in a sandbox | Accepted |
| A page changes the number on the icon past the app | Every page and frame can, with `navigator.setAppBadge`. Chromium asks nobody and has no switch for it. The app sets the right number again every five seconds. So a false one is gone soon after the page is, as after a sign-out, but a page that is open can go on to set it. It tells the page nothing | Accepted |
| A page speaks for another system | The main process listens to each page by itself, so a message belongs to the page it came from. It never names a system | Built |
| `notify` opens something else when clicked | It takes a path, which is resolved against the system's origin. It is refused if the origin changes, or if it is not under `/portal/`. One that is there and is not a page of the portal, as in the row above, such as a share, opens the start of the portal instead. The path is compared as a server reads it: decoded, and with slashes that follow each other as one. What does not decode is refused | Built |
| `notify` imitates another system or the app | A notification begins with the name of the system it came from, as the person knows it from the tab. The page cannot change or push out that line | Built |
| The text of `notify` is more than text | Control characters, line breaks and characters that turn the direction are taken out. A Linux desktop reads markup in a notification, with links that would open without a check, so it is escaped there | Built |
| A page fills the screen with notifications | Ten a minute for each system, up to 100 characters of title and 300 of text. The same one again is not shown again, and a changed one takes the place of the one before | Built |
| A page keeps the app busy with messages | The preload cuts long texts before it sends them, sends one count and one renewal at a time, and drops the rest after 20 messages in a second. A page that has taken over its process gets around that and is refused by the checks above, but it can slow the app down | Accepted |
| A page has the app renew without end | It shares the renewal that runs. For ten seconds after one, it gets the same answer without another, and for one second when it failed | Built |
| A page opens the sign-in in the browser when nobody asked | `signIn` renews first. Only when the system has refused the sign-in of this computer, and the person pressed something in that page a moment ago, the browser opens. Otherwise the app shows its own screen with **Sign in**. A page that has taken over its process can claim the press, and could open the browser in other ways too | Built |
| A count or a notification stays after the sign-in ended | Both go when the person signs out, removes the system or is refused, before the pages end. A page that is ending is not heard any more. Notifications also go when the app ends | Built |
| Somebody reads a notification on a locked screen | The settings of the operating system decide that, and the platform can leave the text out | Accepted |
| A system learns that there are others | It can tell from the height of its page that there is more than one, because the bar with tabs is higher than the one with a name. It does not learn which or how many | Accepted |
| Back opens an address that the app refuses | The history of a page has only what opened in it and what it wrote there for its own origin. It can go there without the app too, and a redirect on the way is checked like any other | Built |
| A page or a frame takes the person to another page of the same system | It can, with a link that asks for a new tab, where a browser would open one. The page goes there itself, so this gives a page nothing that a link in its own place does not: the same refusals, the same question about unsaved work, and no click that nobody made. A frame that may open windows, and not move the page around it, can move it this way, and the request then comes from that page. Back returns. The portal shows what people made in frames that open nothing by themselves | Accepted |
| A page imitates the app's own screens | The tab bar is outside the page, and a page cannot draw over it, except while it fills the screen. A second window is always an ordinary one with a frame and the name of its system: the page does not choose its title, size, place or kind | Built |
| A page stops the app or fills the screen | `alert`, `confirm` and `prompt` do nothing, because one of them stops every tab. A system has ten second windows at most. When the person chose to stay on a page, it cannot ask again for three seconds. A page that hangs is ended by force, so it delays the end of the app by some seconds and does not prevent it | Built |
| A page or a system learns who the person is from a certificate of the computer | None is given, to anybody. A system that needs one does not work in the app | Built |
| Something else speaks to the main process as the tab bar | A message counts only from the top frame of the app's own page at its exact address, and is parsed. The preload of a portal page has its own few messages and cannot send one of these | Built |
| One system reads the storage of another | Each has its own session partition. Signing out, removing the system, and a sign-in that the system refuses end all its pages first, and no page can open another one meanwhile, nor does a click on a notification. The first two then delete everything stored for it, the cache included | Built |
| The memory of a page is written to the disk when the app ends it by force | On macOS and Linux it is a signal that leaves no copy. On Windows it is Electron's own way, which was not examined. A page that crashes by itself is up to the settings of the computer, as in a browser | Built |
| A system answers with more than the app can hold | What the main process reads has a limit, counted after unpacking: 64 KB, and a megabyte for a logo | Built |
| Script gets into the app's own page | It is served from a fixed list of files with `default-src 'none'`. Names from outside are set as text | Built |
| The logo that a system names attacks the app | It is asked for without cookies or redirects, over HTTPS or from the system itself, up to a megabyte, and only as an image. A page of its own, in a process and a storage of its own, turns it into a bitmap of 192 pixels at most, within five seconds, or is ended. So an image that takes for ever to draw, or attacks what draws it, does not reach the tab bar | Built |
| A system has the app ask addresses inside the person's network for its logo | It can, over HTTPS, as every web page can. It does not learn the answer | Accepted |
| Windows ends the app when the computer shuts down | Electron tells the app too late to wait for anything. Files are written whole or not at all, but a renewal that runs in that moment can cost the sign-in, and unsaved work is not asked about | Accepted |
| A page that is out of sight takes the keyboard, and gets what the person types elsewhere | No page gets it by opening or by going to another one (`focusOnNavigation`). The app gives it to the page that comes in sight. With #10 this does not hold for the agents page and what follows it, see below | Built |
| A page that is out of sight asks about unsaved work, and so comes in front of an address that is being typed | The person sees the question of the app, with the name of the system. The address has to be typed again | Accepted |

## Links

Anybody can make the person's computer open a `plexara://` link. It is hostile until it is parsed.

| Threat | Defense | State |
|---|---|---|
| A link adds an attacker's system | The person confirms. The address is the prominent part, because the sender chooses the name. A name in other letters is shown in its `xn--` form. Nothing is asked of the address before that | Built |
| An address that misleads or reaches inside | `https` only, no user name or password, no path, a limit on length. Loopback `http` works only in development builds | Built |
| A link changes a system that is there | It opens the tab and changes nothing | Built |
| Many links, to tire the person or fill the screen | One confirmation at a time. More are dropped | Built |
| An `auth` link signs the person in as the attacker | The app ignores a `state` it did not make, that was used, or that is late. The state belongs to one system, and the link's `url` has to match it | Built |
| The person types an address that is not what it seems | It is read like the one in a link, and only its host and port count. An address with a user name, as in `https://data.example.com@evil.example`, is refused, and so is an address with another scheme than `https`. The next screen shows the host, in `xn--` form when it has other letters, and nothing is asked of it before the person agrees | Built |
| Another program catches the `auth` link | The code works once, and only with the PKCE verifier, which never leaves the main process | Built |

## Sign-in and storage

| Threat | Defense | State |
|---|---|---|
| The renewal credential is read from the disk | Encrypted with `safeStorage`. On Linux without a key store it stays in memory | Built |
| A program of the same person loads code into the app on macOS, to read the credential | The hardened runtime of a signed version refuses it. A version without Apple's signature cannot have that runtime. Such a program is outside of this model in any case | 5 |
| Cookies are read from the disk | The fuse for cookie encryption. On Linux without a key store this does not protect them, and the cookie lasts 15 minutes | Fuse built |
| A stolen renewal credential | Each use replaces it, and the server ends the session when an old one is used | Built, and the server |
| A page gets the renewal credential | Only the main process has it. `renewSession` answers yes or no | Built |
| A sign-out does not reach the system, because the cookie has ended | The app sends the renewal credential to `/portal/auth/desktop/end`, at the system's exact origin and without following a redirect. Only the answer 204 says that the sign-in has ended there. After any other the app signs out with the cookie. When the cookie has ended too, the system keeps the entry of this computer until it runs out. The person can remove it under **Your settings > Desktop app** | Built |
| Secrets in a log or an error | Neither has codes, verifiers, credentials, cookies or full sign-in addresses | Built |
| Somebody on the network | HTTPS with the operating system's trust. A certificate error cannot be passed | Built |

## Running in the background

The app goes on when its window is closed, with the pages of the systems, so that they can count and notify.

| Threat | Defense | State |
|---|---|---|
| The app runs and nobody knows | Windows and Linux show an icon beside the clock, and macOS one in the Dock. Each has **Quit**. Not every Linux desktop shows such an icon. There the menu of a tab has **Quit** too, and starting the app again brings its window back. Without a system there is no tab and nothing to count, so on Windows and Linux the app then ends with its window | Built |
| The app starts at login without having been asked | It is off at first, and only the person turns it on, in a menu. No page and no link can. On Linux it is a file in the person's own `autostart` folder, which holds the path of the app and nothing from outside | Built |

## Agents and their terminals

The app gets a terminal for each project, in which a person runs agents such as Claude Code ([issue #10](https://github.com/plexara/desktop/issues/10)). Until then the app gives a page no program and no file of the computer. A terminal without a sandbox can do what the person can, so this is the most dangerous part of the app.

There are four parts. The **portal** draws an item in its left bar. The **agents page** is a page of the app with the list of projects and the terminal in sight, and lies over the space beside that bar. Each system has one of its own. The **holder** is a process of its own that holds the terminals and outlives the app. The **programs** run in the terminals.

### Who can reach a terminal

| Threat | Defense | State |
|---|---|---|
| A page of a portal starts a program, types into a terminal or reads one | It has no message for that. It can ask for the agents page and close it, and is told how many of the projects of its own system have a blocked agent, as a number. It cannot choose a project, a folder or a command. The main process asks the system for the list of projects, and not the page. The agents page has a preload and messages of its own, which count only from its top frame at its exact address, and reach only the terminals of its system | #10 |
| A page brings the agents page in sight while the person types or clicks, so that the keys go into a terminal, or the second half of a double click allows what an agent asks | The agents page never takes the keyboard by coming in sight. A terminal has it only after the person clicked in the agents page or used a key of the app for it. That click does nothing else, and clicks in the first half second after it came in sight are dropped | #10 |
| A page closes the agents page while the person types a password in a terminal, and gets the rest of it | The portal gets the keyboard back only after the person clicked in it or used a key of the app. Until then the keys go nowhere | #10 |
| A page hides, moves or covers the terminal, so that the person types where they do not see it | The page says only how wide its bar is. The app takes a width within narrow limits and otherwise its own, and lays the agents page over all the rest. While that is in sight the portal cannot fill the screen, and one that fills it leaves that first. A menu of the portal is cut off at the edge, or the agents page is hidden whole: the trial decides | #10 |
| A page imitates the agents page, to have the person type a command or a secret | It can, as it can imitate anything in its own space. It gets what was typed there and nothing runs | Accepted |
| A page puts a command on the clipboard for the person to paste into a terminal | It can, and the app lets it, for **Copy**. It runs only after the person pasted it, and the app asks before a paste with several lines, see below | Accepted |
| A `plexara://` link or a notification of a page starts something | Neither can. A notification of a terminal is made by the app and opens that terminal, without typing into it | #10 |
| Another person on the computer, or a web page, connects to the holder | A socket in a folder that only the person can open, or on Windows a pipe with rights for the person only. Never a port of the network. Both sides check that the other one belongs to the person | #10 |
| Another person on the computer makes the socket or the pipe first, and gets what is typed | The name of a pipe cannot be guessed, and the app checks who holds the other side before it sends anything | #10 |
| A program in a terminal connects to the holder, and types into the terminal of another project | The sandbox keeps the socket from it. Where there is no sandbox it can, as a program that runs as the person | #10 |
| Somebody puts another program in the place of the holder | It is packed with the app, signed where the app is, and started by its full path. Where a copy outside of the app is needed, as for an AppImage and for updates on Windows, it is compared with a checksum in the app before each start | #10 |
| A newer app reads an older holder wrongly, or the other way round | Their messages have a version, and everything is parsed on both sides. When they do not fit, the app says so and asks before it ends anything | #10 |

### What comes from a Plexara

| Threat | Defense | State |
|---|---|---|
| The id or the name of a project becomes a part of a command, a path or a file | An id has only letters, digits, `-` and `_`, and a limit on length, or the project has no terminal. The path of its folder is a hash of the exact origin, the person and the id. A name is only shown, as text | #10 |
| A system gets the folder or the terminal of a project in another one, by using its id | Everything that belongs to a project is kept under the exact origin, the person and the id together | #10 |
| A system sends the agent to an MCP server somewhere else, or has the agent put a secret from its environment in the address | The address has the system's own origin, no user name, query or fragment, and a path of letters, digits, `/`, `-`, `_` and `.` only. Some agents replace `${NAME}` in it. The files are made by a writer for JSON or TOML, and not put together as text | #10 |
| What people wrote in Plexara becomes an instruction on the computer | The instructions that the app writes hold the address and the id, and no other text from the system | #10 |
| A message or a page in a project steers the agent that reads it | It can try, in every program that reads what others wrote, and the instructions of the app have the agent read the channel first. The app does not turn off the questions an agent asks before it acts, and does not suggest it. The sandbox limits what a steered agent reaches on the computer, where there is one. What it may do in Plexara is up to the rights of the person there | Accepted |
| The app gives an agent its own session | It does not. Each agent signs in by itself, with what Plexara gives to such a program | #10 |
| An agent that signs in opens the browser, and with the same service any program outside of the sandbox | It cannot open anything itself. It prints the address and the person clicks it, or a small program of the app passes it on through the check for all links, after the person agreed. It does so through what it prints in its own terminal, and gets no socket of the app or the holder. How the answer of the browser comes back to the agent is a part of the trial | #10 |
| The person signs out of a system, is refused by it or removes it, and its agents go on | The app says what still runs there and asks whether to end it. An agent has its own sign-in, which the person ends in Plexara. When a system is removed, its terminals end, and the app asks before it deletes files | #10 |
| Somebody else signs in to the same system on the same account of the computer, and gets the terminals of the person before, with that person's sign-in | Terminals and folders belong to the person who was signed in too. The app does not know who that is today, so it asks the system | #10 |

### What a program can do

| Threat | Defense | State |
|---|---|---|
| A program reads or changes the person's files | A sandbox around everything that runs in the terminal, the shell too. It gives the folder of the project, the programs of the computer to read, and what an agent needs of its own | #10 |
| There is no sandbox on a system | Then no row here that names it holds, and a steered agent can do all that the person can. Windows has nothing ready for this. The app says so before the first terminal opens there, and the maintainer decides whether it opens at all | Open |
| A program in the sandbox writes something that runs outside of it later, such as a hook in the usual settings of an agent, a file the shell reads at its start, or a program in the `PATH` | None of these can be written from inside. An agent gets a place for its settings, its history and its sign-ins that belongs to the project. Its usual one can be neither written nor read, because it holds what the person did in other projects | #10 |
| A steered agent changes the files that the next one reads: its instructions, its servers, what it may do without asking | It can, in the folder of its project, and nowhere else. The app says when a file that it wrote has changed, and offers to write it again. What the person opens from that folder in another program runs outside of the sandbox | Accepted |
| A link in the folder leads the app outside of it, when it writes or deletes there | The app follows no symbolic link and no junction in the folder of a project | #10 |
| A program in the sandbox has another one do the work, such as Docker, the SSH agent, `launchctl`, `open`, Apple events, `systemd-run` or the X server | The sandbox refuses every service and every socket that is not on a short list. The tests try these by name | #10 |
| A program in a terminal attacks the app: its files, its entry in the key store, its memory, the holder | The sandbox refuses all of them, and signals and debuggers to processes outside of it. For the key store of macOS this depends on what the trial finds, see the sign-in of an agent | #10 |
| The sandbox of an agent does not start inside of this one, and the person turns it off, and the agent's questions with it | macOS refuses one inside the other. The trial looks for a setting for each agent that keeps its questions. Without one the app says that this agent does not work here | Open |
| A program reads the sign-in of an agent | The agent needs it, so what runs beside it in the sandbox can read it too. It must be the sign-in for this project and no other, since an agent keeps those for its servers in the same place. On macOS that is the key store, where a rule for files does not help. What this takes, and whether the person then signs in once for each project, is a part of the trial | Open |
| A program sends what it can read over the network, or reaches servers on this computer and in the person's network | It can. An agent needs the network, and a list of allowed addresses would not hold, since it can write in many places. The computer itself is refused where the system can do that and the sign-in still works | Accepted |
| A program goes on and nobody knows | The list shows it, **Quit** says how many run, and a terminal that is closed ends what runs in it, children included. On macOS a program that detaches itself can go on, still in the sandbox | #10 |
| A program gets a secret of the app from its environment | The environment is made new from a short list. Nothing of Electron or the app is in it | #10 |
| The system asks for the camera or a folder in the name of the app, and the person allows it for a program | On macOS a program in a terminal may count as a part of the app that started it. The trial finds out how the system names it | Open |

### What a terminal shows

| Threat | Defense | State |
|---|---|---|
| What a program prints attacks the app | It is drawn and never read as HTML. The engine is WebAssembly in a sandboxed page with nothing of Node.js. That page may compile WebAssembly (`wasm-unsafe-eval`), and no other page of the app | #10 |
| What a program prints attacks the engine in the holder, which has the rights of the person | The engine runs there as WebAssembly too, or in a process with fewer rights. A terminal whose engine fails ends by itself and does not take others with it | #10 |
| It reads the clipboard, or puts a command there for the person to paste | Reading is refused. Writing works only from the terminal in sight, with a limit on length, and the app shows that it happened | #10 |
| It has the terminal answer with text that the shell then runs | The answers that a program can ask for have a fixed form. Those with text that it chose itself, such as the title, are refused. Only the holder answers, and once: what is drawn again when the app comes back is not answered | #10 |
| A link shows one address and opens another | A click shows the real address first, when it is not the text itself. It then goes through the check for all links: `https:`, `http:` and `mailto:` | #10 |
| A title or a notification imitates the app or another project | It begins with the name of the system and the project, which the program cannot change. Its text is cleaned and cut, and there are ten a minute for each terminal | #10 |
| A program shows a false mark, such as *done* | It can. A mark is a help and not a permission, and nothing happens because of it | Accepted |
| A paste with several lines runs at once | The app asks first. It does not ask when an agent that it knows is in front, which it tells from the program that runs and not from what is shown. That the program says it takes a paste as one piece is not enough, because any output can say that. Control characters are taken out | #10 |
| It prints so much that the app stands still | The holder keeps a limited number of lines and slows the program down. Only the terminal in sight is drawn | #10 |
| What was in a terminal is found on the disk | The app writes none of it, and nothing of it is in a log. An agent keeps its own history, as it does everywhere | #10 |

## Packages and supply chain

| Threat | Defense | State |
|---|---|---|
| The installed app is used to run other code | Fuses, listed below | Built |
| The app's files are changed after installing | ASAR integrity on macOS and Windows. Electron does not have it on Linux, where `.deb` and `.rpm` install files only an administrator can change | Built |
| A harmful package from npm | Exact versions with a lock file that may only point at the npm registry's own address for each package, no install scripts, a week's wait before a new version, a dependency review for each pull request | Built |
| A change that weakens a protection is merged unseen | Lint refuses the options that turn one off, tests of the running and the packaged app, and a branch rule that needs every check | Built |
| A change to the gate itself is merged unseen | The checks run the Makefile, the workflows and the settings of the pull request they judge, so they cannot catch this. Only the review by another agent does, and CodeQL's rule, which GitHub holds | Accepted |
| A harmful GitHub Action | Actions pinned to a commit, the least permissions for each job, no secrets in the checks | Built |
| A changed package on the release page | All are built in a protected environment that a maintainer approves, with checksums and provenance that anybody can check | Built |
| The same, for a person who checks nothing | The app is signed and notarized on macOS, and the installer is signed on Windows. Until the project has the certificates they are not: the person allows the app by hand, and the system could not tell them that it was changed. They are told to take it only from the setup page or the release page | 5 |
| A changed update, by somebody who can write to the release page | What the updater reads has a signature with a key that only the release environment has. The app checks it before it downloads anything, on every system, and the checksum of the file after that. What the signature does not cover is refused when the updater would follow it. macOS and Windows then check the signature of the package too, when the installed version has one. Without Apple's signature the app on macOS takes no update at all | Built |
| The package of another kind of computer is offered, which would replace the app and not run | The signature has the name of the file it is in, and each kind of computer has its own | Built |
| An old release with a hole is offered as an update | The app never goes back to a lower version. Somebody who can write to the release page can still offer one that is newer than the app and not the newest, or none at all | Accepted |
| An update tells the release page who asks | The number that `electron-updater` makes for each computer is not sent. GitHub sees the address of the network, as with every download | Built |
| A page starts an update, or imitates one | Only the app's own timer and menu do. A page cannot reach them, and its notifications begin with the name of its system | Built |
| Somebody takes over the release environment | They can release anything. A maintainer's approval for each run and the rule for its tags stand before it | Accepted |
| Holes in an old Chromium | A supported Electron version, checked every week | Built |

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
