# Installing Plexara Desktop

This version has no signature of Apple or Microsoft yet. macOS and Windows therefore stop it when you open it after a download, and you allow it as described here. A later version will have them, and this step goes away.

Download the app only from your organization's setup page or from `https://github.com/plexara/desktop/releases`.

## macOS

1. Open the `.dmg` file and drag **Plexara Desktop** to **Applications**. `mac-arm64` is for Apple silicon, `mac-x64` for Intel.
2. Open the app. macOS says that it cannot check it. Press **Done**, and not **Move to Trash**.
3. Open **System Settings > Privacy & Security** and scroll down to **Security**. Beside the message about Plexara Desktop, press **Open Anyway**.
4. Confirm with **Open Anyway** and the password of an administrator, or Touch ID.

**Open Anyway** is there for about an hour after you tried to open the app. If you do not see it, open the app again.

On a Mac that your organization manages, an administrator may have to allow the app.

**New versions:** on macOS this version does not update itself, because Apple's updater needs the signature. Download a new version from the same place, quit the app, and put it in the place of the old one. Then allow it again, as in steps 2 to 4. Your systems stay. macOS asks for your password, so that the new version can read your sign-ins: choose **Always Allow**. If you refuse, you sign in to each system again.

## Windows

1. Open the installer, `win-x64` for most computers and `win-arm64` for those with an Arm processor. If your browser holds the download back, choose to keep it.
2. Windows says that it protected your PC. Press **More info**, and then **Run anyway**.

Where **Smart App Control** is on, or your organization allows only known apps, Windows does not offer **Run anyway**. Wait for the version with a signature there.

The app updates itself from then on.

## Linux

| Package | How |
|---|---|
| `.deb`, for Debian and Ubuntu | `sudo apt install ./plexara-desktop-linux-amd64.deb` |
| `.rpm`, for Fedora and Red Hat | `sudo dnf install ./plexara-desktop-linux-x86_64.rpm` |
| AppImage, for others | `chmod +x plexara-desktop-linux-x86_64.AppImage`, and open it. It needs FUSE 2, such as the package `libfuse2` |

For an Arm processor the names end in `arm64.deb`, `aarch64.rpm` and `arm64.AppImage`.

On Ubuntu 23.10 and later take the `.deb`. Ubuntu does not let an AppImage use the sandbox that keeps web pages away from your computer, and the app does not start without it.

The app updates itself from then on. For a `.deb` or `.rpm`, choose **Restart to Update** in its menu, because Linux asks for a password.

## Checking a download

With the [GitHub command line](https://cli.github.com), after `gh auth login`, you can check that a file was built from the source of this project:

```sh
gh attestation verify plexara-desktop-mac-arm64.dmg --repo plexara/desktop
```

## What is new

The [changelog](https://github.com/plexara/desktop/blob/main/CHANGELOG.md) says what each version changes.
