import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { refreshLoginItem, setStartsAtLogin, startsAtLogin } from '../../src/main/login-item.ts';
import { app, resetElectron } from './electron.ts';
import { temporaryPath } from './temporary.ts';

vi.mock('electron', () => import('./electron.ts'));

beforeEach(() => {
  resetElectron();
});

/** Runs as a program of this system, at this path. */
async function runAs(platform: NodeJS.Platform, execPath = '/opt/app', env = {}) {
  app.appData = await temporaryPath('config');
  const values = {
    platform: { value: platform },
    execPath: { value: execPath },
    env: { value: env },
  };
  vi.stubGlobal('process', Object.create(process, values));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
}
const entry = () => readFile(`${app.appData}/autostart/plexara-desktop.desktop`, 'utf8');

describe('starting at login', () => {
  it.each(['darwin', 'win32'] as const)('is a setting of the system on %s', async (platform) => {
    await runAs(platform);
    expect(startsAtLogin()).toBe(false);
    setStartsAtLogin(true);
    expect(app.setLoginItemSettings).toHaveBeenCalledExactlyOnceWith({ openAtLogin: true });
    expect(startsAtLogin()).toBe(true);
    setStartsAtLogin(false);
    expect(startsAtLogin()).toBe(false);
    await expect(readdir(app.appData)).rejects.toThrow('ENOENT');
  });

  it('follows an app on Linux that was moved, and turns nothing on by itself', async () => {
    await runAs('linux', '/opt/old/app');
    app.isPackaged = true;
    refreshLoginItem();
    expect(startsAtLogin()).toBe(false);
    setStartsAtLogin(true);
    vi.stubGlobal('process', Object.create(process, { execPath: { value: '/opt/new/app' } }));
    app.isPackaged = false; // a build that somebody made
    refreshLoginItem();
    expect(await entry()).toContain('TryExec=/opt/old/app\n');
    app.isPackaged = true;
    refreshLoginItem();
    expect(await entry()).toContain('Exec="/opt/new/app"\nTryExec=/opt/new/app\n');
    // A desktop switches it off like this.
    await writeFile(
      `${app.appData}/autostart/plexara-desktop.desktop`,
      `${await entry()}Hidden=true\n`,
    );
    refreshLoginItem('/opt/newer/app');
    expect(await entry()).toBe(
      '[Desktop Entry]\nType=Application\nName=Plexara Desktop\nExec="/opt/newer/app"\nTryExec=/opt/newer/app\nHidden=true\n',
    );
    refreshLoginItem('/opt/app\nExec=/opt/other');
    expect(await entry()).not.toContain('other');
  });

  it('leaves the setting of other systems to them', async () => {
    await runAs('darwin');
    app.isPackaged = true;
    setStartsAtLogin(true);
    refreshLoginItem();
    expect(app.setLoginItemSettings).toHaveBeenCalledOnce();
  });

  it('writes no file for a path that would add a line to it', async () => {
    for (const end of ['\n', '\r']) {
      await runAs('linux', `/opt/app${end}Exec=/opt/other`);
      setStartsAtLogin(true);
      expect(startsAtLogin()).toBe(false);
    }
  });

  it('is a file on Linux, which goes away again', async () => {
    await runAs('linux', '/opt/Plexara Desktop/plexara-desktop');
    expect(startsAtLogin()).toBe(false);
    setStartsAtLogin(true);
    expect(startsAtLogin()).toBe(true);
    expect(await entry()).toBe(
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Plexara Desktop',
        'Exec="/opt/Plexara Desktop/plexara-desktop"',
        'TryExec=/opt/Plexara Desktop/plexara-desktop',
        '',
      ].join('\n'),
    );
    setStartsAtLogin(true); // twice is as good as once
    setStartsAtLogin(false);
    expect(startsAtLogin()).toBe(false);
    setStartsAtLogin(false);
    expect(await readdir(`${app.appData}/autostart`)).toEqual([]);
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
  });

  it('writes a path that a desktop does not read as something else', async () => {
    await runAs('linux', '/home/a/100% "$HOME" `x`\\y');
    setStartsAtLogin(true);
    const lines = (await entry()).split('\n');
    expect(lines[3]).toBe('Exec="/home/a/100%% \\\\"\\\\$HOME\\\\" \\\\`x\\\\`\\\\\\\\y"');
    expect(lines[4]).toBe('TryExec=/home/a/100% "$HOME" `x`\\\\y');
  });

  it('starts an AppImage by its own file, and nothing that only says so', async () => {
    const env = { APPIMAGE: '/home/a/Plexara.AppImage', APPDIR: '/tmp/.mount_a' };
    await runAs('linux', '/tmp/.mount_a/plexara-desktop', env);
    setStartsAtLogin(true);
    expect(await entry()).toContain('Exec="/home/a/Plexara.AppImage"');
    for (const [path, values] of [
      ['/opt/app', env], // started by another AppImage, whose variables it has
      ['/tmp/.mount_ab/app', env],
      ['/opt/app', { APPIMAGE: env.APPIMAGE }],
      ['/tmp/.mount_a/app', { APPDIR: env.APPDIR }],
    ] as const) {
      await runAs('linux', path, values);
      setStartsAtLogin(true);
      expect(await entry()).toContain(`Exec="${path}"`);
    }
  });

  it('stays as it is on a disk that cannot be written', async () => {
    await runAs('linux');
    await mkdir(app.appData);
    await writeFile(`${app.appData}/autostart`, 'a file in the place of the folder');
    setStartsAtLogin(true);
    expect(startsAtLogin()).toBe(false);
    expect(await readFile(`${app.appData}/autostart`, 'utf8')).toBe(
      'a file in the place of the folder',
    );
  });
});
