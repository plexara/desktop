import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';
import { chromium, expect, test } from '@playwright/test';

import { testArguments, withDataDirectory } from '../launch.ts';

/**
 * What the setup page of the platform links to, at the newest release
 * (`ui/src/pages/desktop/downloads.ts` in txn2/mcp-data-platform). A change here breaks that page.
 */
const downloads: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ['mac-arm64.dmg', 'mac-x64.dmg'],
  win32: ['win-x64.exe', 'win-arm64.exe'],
  linux: [
    'linux-x86_64.AppImage',
    'linux-amd64.deb',
    'linux-x86_64.rpm',
    'linux-arm64.AppImage',
    'linux-arm64.deb',
    'linux-aarch64.rpm',
  ],
};

const isMac = process.platform === 'darwin';

/** The app that `npm run package` left, before it goes into an installer. */
function findPackagedApp(architecture: string = process.arch): string {
  const arm = architecture === 'arm64' ? '-arm64' : '';
  const paths: Partial<Record<NodeJS.Platform, string>> = {
    darwin: `mac${arm}/Plexara Desktop.app/Contents/MacOS/Plexara Desktop`,
    win32: `win${arm}-unpacked/Plexara Desktop.exe`,
    linux: `linux${arm}-unpacked/plexara-desktop`,
  };
  const path = join('release', paths[process.platform] ?? '');
  if (!existsSync(path)) throw new Error(`${path} is missing: run "npm run package" first`);
  return path;
}

test('has the names that the setup page links to, for every kind of computer', async () => {
  const names = (downloads[process.platform] ?? []).map((name) => `plexara-desktop-${name}`);
  expect(names).not.toEqual([]);
  expect(names.filter((name) => !existsSync(join('release', name)))).toEqual([]);
  const { mtimeMs: built } = await stat('dist/main.js');
  for (const name of names) {
    const { mtimeMs: packaged } = await stat(join('release', name));
    expect(packaged, `${name} is from an older build`).toBeGreaterThan(built);
  }
});

for (const architecture of ['x64', 'arm64']) {
  test(`has every fuse in the state the threat model names, on ${architecture}`, async () => {
    const wire = await getCurrentFuseWire(findPackagedApp(architecture));

    const { version, ...fuses } = wire;
    expect(version).toBe('1');
    // A fuse that a new Electron version adds makes this fail, so that somebody decides on it.
    expect(fuses).toEqual({
      [FuseV1Options.RunAsNode]: FuseState.DISABLE,
      [FuseV1Options.EnableCookieEncryption]: FuseState.ENABLE,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: FuseState.DISABLE,
      [FuseV1Options.EnableNodeCliInspectArguments]: FuseState.DISABLE,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: FuseState.ENABLE,
      [FuseV1Options.OnlyLoadAppFromAsar]: FuseState.ENABLE,
      [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: FuseState.DISABLE,
      [FuseV1Options.GrantFileProtocolExtraPrivileges]: FuseState.DISABLE,
      [FuseV1Options.WasmTrapHandlers]: FuseState.ENABLE,
    });
  });
}

test('looks for updates only in a release', () => {
  const resources = isMac ? '../../Resources' : '../resources';
  const isRelease = existsSync(join(findPackagedApp(), resources, 'app-update.yml'));
  expect(isRelease).toBe(process.env['IS_RELEASE'] === 'true');
});

test('says that it opens the links, and has its own icon', async () => {
  test.skip(process.platform !== 'darwin', 'elsewhere the installer or the app itself says it');
  const contents = join(findPackagedApp(), '../..');
  const list = await readFile(join(contents, 'Info.plist'), 'utf8');
  expect(list).toMatch(/<key>CFBundleURLSchemes<\/key>\s*<array>\s*<string>plexara<\/string>/);
  const icon = /<key>CFBundleIconFile<\/key>\s*<string>([\w.]+)<\/string>/.exec(list)?.[1] ?? '';
  expect(icon).toBe('icon.icns'); // Electron's own is electron.icns
  expect(existsSync(join(contents, 'Resources', icon))).toBe(true);
});

test('starts and shows its page', async () => {
  await withDataDirectory(async (dataDirectory) => {
    // Playwright's own way to start Electron needs --inspect, which the fuses turn off.
    const app = spawn(
      findPackagedApp(),
      ['--remote-debugging-port=0', ...testArguments(dataDirectory)],
      { stdio: 'ignore' },
    );
    const exited = once(app, 'exit');
    try {
      const portFile = join(dataDirectory, 'DevToolsActivePort');
      const readPort = async () =>
        existsSync(portFile) ? (await readFile(portFile, 'utf8')).split('\n')[0] : '';
      await expect.poll(readPort, { timeout: 20_000 }).toMatch(/^\d+$/);
      const port = await readPort();
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port ?? ''}`);
      const [context] = browser.contexts();
      if (context === undefined) throw new Error('the app has no browser context');
      const page = context.pages()[0] ?? (await context.waitForEvent('page'));
      await expect(page.getByRole('heading')).toHaveText('Add your first system');
      await browser.close();
    } finally {
      app.kill();
      await exited;
    }
  });
});
