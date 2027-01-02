/**
 * Makes the packages of a release, for the operating system it runs on. The release workflow says
 * whether there is a certificate for it. If so, it fails without one and leaves no package unsigned.
 */
import { rm } from 'node:fs/promises';

import { build } from 'electron-builder';
import type { Configuration } from 'electron-builder';

import { hasCertificate } from './certificates.ts';

function need(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

/** The certificate of macOS and the key for its notarization are read by electron-builder itself. */
function describeSigning(): Configuration {
  if (process.platform === 'darwin' && !hasCertificate('SIGNS_MAC')) {
    // Apple silicon runs nothing without a signature. This one names nobody, so the app cannot have
    // the hardened runtime, which loads only what the same signer made, nor take updates.
    return { mac: { identity: '-', hardenedRuntime: false, notarize: false }, publish: null };
  }
  if (process.platform === 'win32' && !hasCertificate('SIGNS_WINDOWS')) return {};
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

const signing = describeSigning();
await rm('release', { recursive: true, force: true });
await build({
  publish: 'never', // the workflow does it, when every system is done
  config: {
    extends: 'electron-builder.yml',
    // Only a package with this looks for updates.
    publish: { provider: 'github', owner: 'plexara', repo: 'desktop' },
    ...signing,
  },
});
