# Releasing

A release is made by the workflow `release.yml`, from a tag. It makes a draft, and nobody gets it before a maintainer publishes it.

1. Set the version in `package.json` with `npm version --no-git-tag-version 1.2.3`, in a pull request of its own.
2. When it is merged and every check of `main` is green, tag that commit: `git tag v1.2.3 && git push origin v1.2.3`.
3. Approve the run in the environment `release`, once for the packages and once for the draft. It builds, signs and tests the packages on each system, and drafts the release.
4. Install a package from the draft and sign in with it. Then publish the draft. Apps that are installed find it within four hours.

Publish a release only as the newest one, and do not change its files. An app compares them with what was signed. To take one back, release a higher version.

## What each release has

- The packages of the README, and for macOS a `.zip` that the updater takes
- `latest*.yml`, which the updater reads, signed with the release key
- `plexara-desktop.cdx.json`, the list of what it was built from
- `SHA256SUMS`, and an attestation of where each file was built: `gh attestation verify <file> --repo plexara/desktop`

## The environment `release`

Make it before the first tag: GitHub makes one without protection for a workflow that names one that is not there. Only tags `v*` may use it, and a maintainer has to approve each of its steps.

| Secret | What it is |
|---|---|
| `RELEASE_KEY` | The private half of the key in `src/main/release-key.ts`, in PEM |
| `MAC_CERTIFICATE`, `MAC_CERTIFICATE_PASSWORD` | A "Developer ID Application" certificate with its key, as base64 of a `.p12`, and its password |
| `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | A key of App Store Connect, for the notarization |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | The account that may sign with Azure Artifact Signing |

| Variable | What it is |
|---|---|
| `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE` | Where it signs |
| `WINDOWS_PUBLISHER` | The name in the Windows certificate. The updater refuses a package from another one |

To make the first key, outside this folder, with OpenSSL 3. The one of macOS cannot do it, so there it is `brew install openssl@3` first:

```bash
PATH="$(brew --prefix openssl@3)/bin:$PATH" # on macOS
openssl genpkey -algorithm ed25519 -out release.pem
openssl pkey -in release.pem -pubout
```

Put the file in the environment as `RELEASE_KEY` and in a safe place of its own, and what the last command prints into the list in `src/main/release-key.ts`. Until then the list is empty, `sign-release.ts` refuses to sign, and an app takes no update.

**Do not lose `RELEASE_KEY`.** An installed app takes no update that was signed with a key that it does not have. To change it:

1. Add the new public key to the list in `src/main/release-key.ts`, and release that version, still signed with the old key.
2. Wait until people have it. Who has not updated by then has to install the app again by hand.
3. Put the new key in the environment, and remove the old one from the list. If the old key was stolen, do this at once.
