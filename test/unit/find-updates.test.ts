import { createPublicKey } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, it, onTestFinished, vi } from 'vitest';

import { findUpdates } from '../../src/main/find-updates.ts';
import { releaseKeys } from '../../src/main/release-key.ts';
import { autoUpdater } from './electron.ts';
import { temporaryPath } from './temporary.ts';

vi.mock('electron', () => import('./electron.ts'));
const updater = vi.hoisted((): { autoInstallOnAppQuit?: boolean; on: () => void } => ({
  on: () => undefined,
}));
vi.mock('electron-updater', () => ({ default: { autoUpdater: updater } }));

function find(resourcesPath: string, platform: string, env = {}) {
  const changes = { resourcesPath, platform, env, execPath: '/tmp/.mount_a/plexara-desktop' };
  const fields = Object.entries(changes).map(([name, value]) => [name, { value }] as const);
  vi.stubGlobal('process', Object.create(process, Object.fromEntries(fields)));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return findUpdates({ relaunch: () => undefined, onChange: () => undefined });
}

it('looks for updates only in a package of a release', async () => {
  const resources = await temporaryPath('resources');
  await mkdir(resources, { recursive: true });
  expect(find(resources, 'darwin')).toBeUndefined();
  await writeFile(join(resources, 'app-update.yml'), '');
  expect(find(resources, 'darwin')).toBeDefined();
});

it('installs at the end, unless Linux would ask for a password then', async () => {
  const resources = await temporaryPath('resources');
  await mkdir(resources, { recursive: true });
  await writeFile(join(resources, 'app-update.yml'), '');
  const installsAtEnd = (...on: [string, object?]) => {
    find(resources, ...on);
    return updater.autoInstallOnAppQuit;
  };
  expect(installsAtEnd('darwin')).toBe(true);
  expect(installsAtEnd('win32')).toBe(true);
  expect(installsAtEnd('linux')).toBe(false);
  const image = { APPIMAGE: '/home/a/plexara.AppImage', APPDIR: '/tmp/.mount_a' };
  expect(installsAtEnd('linux', image)).toBe(true);
  // A program in an AppImage started this one, and left its own variables.
  expect(installsAtEnd('linux', { ...image, APPDIR: '/tmp/.mount_other' })).toBe(false);
});

it('waits for the updater of Electron on macOS only', async () => {
  const resources = await temporaryPath('resources');
  await mkdir(resources, { recursive: true });
  await writeFile(join(resources, 'app-update.yml'), '');
  const count = () => autoUpdater.listenerCount('update-downloaded');
  const before = count();
  for (const platform of ['win32', 'linux']) find(resources, platform);
  expect(count()).toBe(before);
  find(resources, 'darwin');
  expect(count()).toBe(before + 1);
});

it('has keys that can check a signature', () => {
  for (const key of releaseKeys) {
    expect(createPublicKey(key).asymmetricKeyType).toBe('ed25519');
    // A point that is no real key would take signatures that anybody can make.
    expect(
      Buffer.from(createPublicKey(key).export({ format: 'jwk' }).x ?? '', 'base64url').filter(
        (it) => it !== 0,
      ).length,
    ).toBeGreaterThan(16);
  }
});
