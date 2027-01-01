/**
 * Makes the signed packages of a release, for the operating system it runs on. Only the release
 * workflow has what it needs: without a certificate it fails, and never leaves a package unsigned.
 */
import { rm } from 'node:fs/promises';

import { build } from 'electron-builder';
import type { Configuration } from 'electron-builder';

function need(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

/** The certificate of macOS and the key for its notarization are read by electron-builder itself. */
function describeSigning(): Configuration {
  if (process.platform === 'darwin') {
    for (const name of ['CSC_LINK', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER']) {
      need(name);
    }
    const entitlements = 'assets/entitlements.plist';
    return {
      forceCodeSigning: true,
      mac: {
        hardenedRuntime: true,
        notarize: true,
        entitlements,
        entitlementsInherit: entitlements,
        target: [{ target: 'zip', arch: ['arm64', 'x64'] }], // for the updater, besides the dmg
      },
    };
  }
  if (process.platform === 'win32') {
    return {
      forceCodeSigning: true,
      win: {
        azureSignOptions: {
          publisherName: need('WINDOWS_PUBLISHER'), // the updater compares it
          endpoint: need('AZURE_SIGNING_ENDPOINT'),
          codeSigningAccountName: need('AZURE_SIGNING_ACCOUNT'),
          certificateProfileName: need('AZURE_SIGNING_PROFILE'),
        },
      },
    };
  }
  return {}; // Linux has no signature of its own: see src/main/updates.ts
}

await rm('release', { recursive: true, force: true });
await build({
  publish: 'never', // the workflow does it, when every system is done
  config: {
    extends: 'electron-builder.yml',
    // Only a package with this looks for updates.
    publish: { provider: 'github', owner: 'plexara', repo: 'desktop' },
    ...describeSigning(),
  },
});
