# Security

## Reporting a vulnerability

Please do not open a public issue. Write to [support@plexara.io](mailto:support@plexara.io) with "Security" in the subject, and include:

- the version of the app, and the operating system
- the steps to reproduce it
- what somebody could do with it

Leave out passwords, sign-in links and the content of private systems.

We answer within three business days and tell you what we found within seven. We agree with you on when to publish, and name you in the advisory if you want that.

## Supported versions

Fixes go into the latest version. The app installs it by itself on Windows and Linux. On macOS it does so from the first version with Apple's signature on, and until then you [install it by hand](docs/installing.md).

## What belongs here

- The app, its packages and its updates belong here. [docs/threat-model.md](docs/threat-model.md) says what the app defends against, and what it does not.
- The portal and the sign-in on the server belong to the [platform](https://github.com/txn2/mcp-data-platform/security/policy).
- Electron and Chromium have [their own process](https://github.com/electron/electron/security/policy). Tell us too if the app makes such a problem worse, or stays on a version that has it.
