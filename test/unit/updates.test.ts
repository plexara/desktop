import { generateKeyPairSync, sign } from 'node:crypto';
import { EventEmitter } from 'node:events';

import type { AppUpdater } from 'electron-updater';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Updates } from '../../src/main/updates.ts';
import type { UpdatesOptions } from '../../src/main/updates.ts';
import { describeRelease, nameReleaseFile } from '../../src/shared/release.ts';
import * as electron from './electron.ts';

vi.mock('electron', () => import('./electron.ts'));

const { app, choose, dialog, Notification } = electron;
const keys = generateKeyPairSync('ed25519');
const nextKeys = generateKeyPairSync('ed25519');
const relaunch = vi.fn();
const onMove = vi.fn();
const minute = 60_000;
const hour = 60 * minute;

beforeEach(() => {
  electron.resetElectron();
  for (const call of [app.quit, app.exit, relaunch]) call.mockClear();
  dialog.showMessageBox.mockClear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const release = {
  version: '1.1.0',
  files: [
    { url: 'plexara-desktop-mac-arm64.zip', sha512: 'abc', size: 3 },
    { url: 'plexara-desktop-mac-x64.zip', sha512: 'def' },
  ],
};
const releaseFile = 'latest-mac.yml';
const signed = (of = release, key = keys.privateKey, file = releaseFile) => ({
  ...of,
  signature: sign(null, Buffer.from(describeRelease(file, of)), key).toString('base64'),
});

class FakeUpdater extends EventEmitter {
  logger: unknown = console;
  allowDowngrade = true;
  disableWebInstaller = false;
  requestHeaders: object | null = null;
  autoInstallOnAppQuit: boolean | undefined;
  isSupported = vi.fn(() => true);
  isUpdateSupported: (release: object) => unknown = this.isSupported;
  readonly checkForUpdates = vi.fn<() => Promise<object | null>>(() =>
    Promise.resolve({ isUpdateAvailable: false }),
  );
  readonly quitAndInstall = vi.fn();

  /** Has the next check find a version, and gives what ends its download. */
  find(found = release) {
    const download = Promise.withResolvers<string[]>();
    this.checkForUpdates.mockImplementationOnce(() => {
      this.emit('update-available', found);
      return Promise.resolve({
        isUpdateAvailable: true,
        updateInfo: found,
        downloadPromise: download.promise,
      });
    });
    return {
      finish: () => this.emit('update-downloaded', found),
      fail: () => {
        this.emit('error', new Error('no network'));
        download.reject(new Error('no network'));
      },
    };
  }
}

const inPem = (key: typeof keys) =>
  key.publicKey.export({ type: 'spki', format: 'pem' }).toString();

function create(changes: Partial<UpdatesOptions> = {}) {
  const updater = new FakeUpdater();
  const onChange = vi.fn();
  const updates = new Updates({
    updater: updater as unknown as AppUpdater,
    releaseKeys: [inPem(keys), inPem(nextKeys)],
    releaseFile,
    installsAtEnd: true,
    startsAgain: true,
    relaunch,
    onMove,
    onChange,
    ...changes,
  });
  const label = () => updates.describeItem().label;
  const press = async () => {
    choose([updates.describeItem()], label() ?? '');
    await vi.advanceTimersByTimeAsync(0);
  };
  return { updater, updates, onChange, label, press };
}

describe('Updates', () => {
  it('takes only what the release key signed', async () => {
    const { updater } = create();
    const takes = (of: object) => updater.isUpdateSupported(of);
    expect(await takes(signed())).toBe(true);
    expect(await takes(signed(release, nextKeys.privateKey))).toBe(true);
    expect(await takes({ ...signed(), tag: 'v1.1.0' })).toBe(true);
    const other = generateKeyPairSync('ed25519').privateKey;
    const [first, second] = release.files;
    for (const changed of [
      release,
      { ...release, signature: '' },
      { ...release, signature: 5 },
      signed(release, other),
      signed(release, keys.privateKey, 'latest.yml'), // for another kind of computer
      { ...signed(), packages: { x64: { path: 'a.7z', sha512: 'abc' } } },
      { ...signed(), tag: 'v1.0.0' },
      { ...signed(), files: [first, { ...second, isAdminRightsRequired: true }] },
      { ...signed(), tag: '../../other/releases/download/v1.1.0' },
      { ...signed(), version: '9.9.9' },
      { ...signed(), files: [first] },
      { ...signed(), files: [second, first] },
      { ...signed(), files: [{ ...first, sha512: 'bad' }, second] },
      { ...signed(), files: [{ ...first, url: 'https://example.com/a.zip' }, second] },
    ]) {
      await expect(takes(changed)).rejects.toThrow('no signature of ours');
    }
    expect(updater.isSupported).toHaveBeenCalledTimes(3);
    updater.isSupported.mockReturnValueOnce(false); // the computer is too old for it
    expect(await takes(signed())).toBe(false);
  });

  it('signs a text that stays the same, or installed apps would refuse what comes next', () => {
    expect(describeRelease(releaseFile, release)).toBe(
      '["plexara-desktop release","latest-mac.yml","1.1.0",[["plexara-desktop-mac-arm64.zip","abc"],["plexara-desktop-mac-x64.zip","def"]]]',
    );
  });

  it('names the file of each kind of computer', () => {
    expect(nameReleaseFile('darwin', 'arm64')).toBe('latest-mac.yml');
    expect(nameReleaseFile('darwin', 'x64')).toBe('latest-mac.yml');
    expect(nameReleaseFile('win32', 'x64')).toBe('latest.yml');
    expect(nameReleaseFile('linux', 'x64')).toBe('latest-linux.yml');
    expect(nameReleaseFile('linux', 'arm64')).toBe('latest-linux-arm64.yml');
  });

  it('never goes back to an older version, writes no log and sends no number of its own', () => {
    for (const installsAtEnd of [true, false]) {
      const { updater } = create({ installsAtEnd });
      expect(updater.disableWebInstaller).toBe(true);
      expect(updater.requestHeaders).toEqual({ 'x-user-staging-id': 'none' });
      expect(updater.allowDowngrade).toBe(false);
      expect(updater.logger).toBeNull();
      expect(updater.autoInstallOnAppQuit).toBe(installsAtEnd);
    }
  });

  it('looks at the start and every four hours, and says nothing', async () => {
    const { updater, updates } = create();
    updater.checkForUpdates.mockRejectedValueOnce(new Error('no network'));
    updates.start();
    await vi.advanceTimersByTimeAsync(4 * hour - 1);
    expect(updater.checkForUpdates).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it('looks when it is asked, and says what it found', async () => {
    const { updater, updates, press, label } = create();
    expect(updates.describeItem()).toMatchObject({ label: 'Check for Updates…', enabled: true });
    await press();
    expect(dialog.showMessageBox).toHaveBeenLastCalledWith({
      type: 'info',
      message: 'You have the newest version.',
      detail: 'Plexara Desktop 1.0.0',
    });
    const failed = {
      type: 'info',
      message: 'The app could not look for a new version.',
      detail: 'Try again later.',
    };
    updater.checkForUpdates.mockResolvedValueOnce(null);
    await press();
    expect(dialog.showMessageBox).toHaveBeenLastCalledWith(failed);
    dialog.showMessageBox.mockClear();
    updater.checkForUpdates.mockRejectedValueOnce(new Error('no network'));
    await press();
    expect(dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(failed);
    expect(label()).toBe('Check for Updates…');
  });

  it('cannot be asked twice at once', async () => {
    const { updater, updates } = create();
    const check = Promise.withResolvers<object | null>();
    updater.checkForUpdates.mockReturnValueOnce(check.promise);
    updates.start();
    expect(updates.describeItem()).toMatchObject({ label: 'Check for Updates…', enabled: false });
    updates.start();
    expect(updater.checkForUpdates).toHaveBeenCalledOnce();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
    check.resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.describeItem().enabled).toBe(true);
  });

  it.each([
    [true, 'It is installed when you quit the app.'],
    [false, 'Choose "Restart to Update" in the menu of the app.'],
  ])(
    'says once that a version is there, when it installs at the end: %s',
    async (installsAtEnd, body) => {
      const { updater, updates, onChange, press } = create({ installsAtEnd });
      const download = updater.find();
      await press();
      expect(updates.describeItem()).toMatchObject({
        label: 'Downloading Update…',
        enabled: false,
      });
      expect(dialog.showMessageBox).not.toHaveBeenCalled();
      onChange.mockClear();
      download.finish();
      expect(onChange).toHaveBeenCalledOnce();
      expect(updates.describeItem().label).toBe('Restart to Update');
      updater.emit('error', new Error('a later fault')); // what is there can be installed
      expect(updates.describeItem().label).toBe('Restart to Update');
      expect(Notification.all.map(({ options }) => options)).toEqual([
        { title: 'Plexara Desktop 1.1.0 is ready', body },
      ]);
      expect(Notification.all[0]?.show).toHaveBeenCalledOnce();
    },
  );

  it('looks for a newer one than what is there, and does not load that again', async () => {
    const { updater, updates, label, onChange } = create();
    const takes = (of: object) => updater.isUpdateSupported(of);
    const first = updater.find();
    updates.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(await takes(signed())).toBe(true); // as when a download failed
    first.finish();
    expect(await takes(signed())).toBe(false);
    const newer = { ...release, version: '1.2.0' };
    expect(await takes(signed(newer))).toBe(true);
    onChange.mockClear();
    const second = updater.find(newer);
    await vi.advanceTimersByTimeAsync(4 * hour);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(label()).toBe('Restart to Update'); // the first one is still there
    expect(onChange).not.toHaveBeenCalled();
    second.finish();
    expect(Notification.all.map(({ options }) => options['title'])).toEqual([
      'Plexara Desktop 1.1.0 is ready',
      'Plexara Desktop 1.2.0 is ready',
    ]);
    expect(await takes(signed(newer))).toBe(false);
  });

  it('forgets what was loaded when a newer one cannot be', async () => {
    const { updater, updates, label } = create();
    const takes = (of: object) => updater.isUpdateSupported(of);
    const first = updater.find();
    updates.start();
    await vi.advanceTimersByTimeAsync(0);
    first.finish();
    updater.checkForUpdates.mockRejectedValueOnce(new Error('no network')); // no download began
    await vi.advanceTimersByTimeAsync(4 * hour);
    expect(label()).toBe('Restart to Update');
    const second = updater.find({ ...release, version: '1.2.0' });
    await vi.advanceTimersByTimeAsync(4 * hour);
    second.fail(); // which empties the folder of both
    await vi.advanceTimersByTimeAsync(0);
    expect(label()).toBe('Check for Updates…');
    expect(await takes(signed())).toBe(true);
  });

  it('keeps what is there when only the end of its download failed', async () => {
    const { updater, updates, label } = create();
    const download = updater.find();
    updates.start();
    await vi.advanceTimersByTimeAsync(0);
    download.finish();
    download.fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(label()).toBe('Restart to Update');
  });

  it('takes an update from no key at all', async () => {
    const { updater } = create({ releaseKeys: [] });
    await expect(updater.isUpdateSupported(signed())).rejects.toThrow('no signature of ours');
  });

  it('waits on macOS until the system has taken the package', async () => {
    const native = new EventEmitter();
    const { updater, updates, label } = create({ native: native as never });
    const load = async () => {
      const download = updater.find();
      updates.start();
      await vi.advanceTimersByTimeAsync(0);
      download.finish();
      expect(label()).toBe('Downloading Update…');
    };
    await load();
    updater.emit('error', new Error('the disk is read-only'));
    expect(label()).toBe('Check for Updates…');
    expect(Notification.all).toEqual([]);
    await load();
    native.emit('update-downloaded');
    expect(label()).toBe('Restart to Update');
    expect(Notification.all[0]?.options['title']).toBe('Plexara Desktop 1.1.0 is ready');
    // It refuses a newer one, which is then tried again.
    const newer = { ...release, version: '1.2.0' };
    const download = updater.find(newer);
    await vi.advanceTimersByTimeAsync(4 * hour);
    download.finish();
    download.fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(label()).toBe('Check for Updates…');
    expect(await updater.isUpdateSupported(signed(newer))).toBe(true);
  });

  it('tries again later when the download fails', async () => {
    const { updater, updates, label } = create();
    const download = updater.find();
    updates.start();
    await vi.advanceTimersByTimeAsync(0);
    download.fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(label()).toBe('Check for Updates…');
    await vi.advanceTimersByTimeAsync(4 * hour);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('restarts only when the person asked for it, and the app has ended in order', async () => {
    const { updater, updates, press } = create();
    expect(updates.finish()).toBe(false);
    const download = updater.find();
    await press();
    download.finish();
    await press();
    expect(app.quit).toHaveBeenCalledOnce();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    updates.stay(); // for unsaved work
    expect(updates.finish()).toBe(false);
    await press();
    expect(updates.finish()).toBe(true);
    expect(updater.quitAndInstall).toHaveBeenCalledExactlyOnceWith(true, true);
    expect(app.exit).not.toHaveBeenCalled();
    expect(relaunch).not.toHaveBeenCalled();
  });

  it('starts the new version for a person who starts the app while it ends', async () => {
    for (const installsAtEnd of [true, false]) {
      const { updater, updates, press } = create({ installsAtEnd });
      const download = updater.find();
      await press();
      download.finish();
      expect(updates.startAgain()).toBe(installsAtEnd);
      expect(updates.finish()).toBe(installsAtEnd);
      await press(); // the person asked for it, so it comes back by itself
      expect(updates.startAgain()).toBe(true);
    }
  });

  it('installs nothing once the old version is going to start', async () => {
    const { updater, updates, press } = create();
    const download = updater.find();
    await press();
    expect(updates.startAgain()).toBe(false);
    expect(updater.autoInstallOnAppQuit).toBe(false);
    download.finish();
    expect(updates.startAgain()).toBe(false); // a second click
    expect(updates.finish()).toBe(false);
  });

  it('starts an AppImage from where the update put it', async () => {
    const { updater, updates, press } = create({ startsAgain: false });
    const download = updater.find();
    await press();
    download.finish();
    await press();
    updater.quitAndInstall.mockImplementationOnce(() => {
      updater.emit('appimage-filename-updated', '/home/a/plexara-1.1.0.AppImage');
    });
    updates.finish();
    expect(relaunch).toHaveBeenCalledExactlyOnceWith('/home/a/plexara-1.1.0.AppImage');
    expect(onMove).toHaveBeenCalledExactlyOnceWith('/home/a/plexara-1.1.0.AppImage');
  });

  it.each([
    ['fails', true],
    ['fails', false],
    ['says nothing', true],
    ['says nothing', false],
  ])(
    'comes back once when the installer %s, which starts the app: %s',
    async (way, startsAgain) => {
      const { updater, updates, press } = create({ startsAgain });
      const download = updater.find();
      await press();
      download.finish();
      await press();
      // The updater tries again when the app ends, and fails again.
      app.exit.mockImplementationOnce(() => {
        updater.emit('error', new Error('no file'));
      });
      updates.finish();
      expect(updater.quitAndInstall).toHaveBeenCalledExactlyOnceWith(true, startsAgain);
      expect(relaunch).toHaveBeenCalledTimes(startsAgain ? 0 : 1);
      if (way === 'fails') updater.emit('error', new Error('no password'));
      else {
        await vi.advanceTimersByTimeAsync(minute - 1);
        expect(app.exit).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
      }
      expect(relaunch).toHaveBeenCalledOnce();
      expect(app.exit).toHaveBeenCalled();
    },
  );
});
