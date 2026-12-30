import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';
import { chromium, expect, test } from '@playwright/test';

import { testArguments, withDataDirectory } from '../launch.ts';

/** The app that `npm run package` left for this computer, before it goes into an installer. */
function findPackagedApp(): string {
  const arm = process.arch === 'arm64' ? '-arm64' : '';
  const paths: Partial<Record<NodeJS.Platform, string>> = {
    darwin: `mac${arm}/Plexara Desktop.app/Contents/MacOS/Plexara Desktop`,
    win32: `win${arm}-unpacked/Plexara Desktop.exe`,
    linux: `linux${arm}-unpacked/plexara-desktop`,
  };
  const path = join('release', paths[process.platform] ?? '');
  if (!existsSync(path)) throw new Error(`${path} is missing: run "npm run package" first`);
  return path;
}

test('has every fuse in the state the threat model names', async () => {
  const wire = await getCurrentFuseWire(findPackagedApp());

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
