import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';

import { _electron, expect, test as base } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';

import { testArguments, withDataDirectory } from '../launch.ts';

const test = base.extend<{ dataDirectory: string; app: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires a destructured argument
  dataDirectory: async ({}, use) => {
    await withDataDirectory(use);
  },
  app: async ({ dataDirectory }, use) => {
    const app = await _electron.launch({
      args: ['.', ...testArguments(dataDirectory)],
      chromiumSandbox: true,
    });
    await use(app);
    await app.close();
  },
  page: async ({ app }, use) => {
    await use(await app.firstWindow());
  },
});

test('opens one window with the page of the app', async ({ app, page, dataDirectory }) => {
  await expect(page).toHaveTitle('Plexara Desktop');
  await expect(page.getByRole('heading')).toHaveText('Add your first system');
  await expect(page.locator('body')).toHaveCSS('display', 'grid'); // the stylesheet loaded
  expect(app.windows()).toHaveLength(1);
  expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(dataDirectory);
});

test('gives the page a sandbox and nothing of Node.js or Electron', async ({ app, page }) => {
  const [pid] = await app.evaluate(({ webContents }) =>
    webContents.getAllWebContents().map((contents) => contents.getOSProcessId()),
  );
  if (process.platform === 'linux') {
    // Electron does not report it here. 2 means that a filter limits the system calls.
    expect(await readFile(`/proc/${String(pid)}/status`, 'utf8')).toMatch(/^Seccomp:\s+2$/m);
  } else {
    const metrics = await app.evaluate(({ app }) => app.getAppMetrics());
    expect(metrics.find((metric) => metric.pid === pid)?.sandboxed).toBe(true);
  }
  expect(
    await page.evaluate(() =>
      ['require', 'process', 'module', 'Buffer', 'electron'].filter((name) => name in window),
    ),
  ).toEqual([]);
});

test('does not let the page leave, open a window or run a script it was given', async ({
  app,
  page,
}) => {
  // A handle, so that the listener is in place before the page tries.
  const navigation = await app.evaluateHandle(({ webContents }) => ({
    refused: new Promise<boolean>((resolve) => {
      webContents.getAllWebContents()[0]?.once('will-frame-navigate', (event) => {
        resolve(event.defaultPrevented);
      });
    }),
  }));

  const opened = await page.evaluate(() => window.open('https://example.com') !== null);
  await page.evaluate(() => {
    const script = document.createElement('script');
    script.textContent = 'document.title = "changed"';
    document.body.append(script);
    location.href = 'https://example.com';
  });

  expect(await navigation.evaluate(({ refused }) => refused)).toBe(true);
  expect(opened).toBe(false);
  // Asked of the app: Playwright's page waits for the navigation that was refused.
  const pages = await app.evaluate(({ webContents }) =>
    webContents.getAllWebContents().map((contents) => [contents.getURL(), contents.getTitle()]),
  );
  expect(pages).toEqual([['plexara-desktop://app/index.html', 'Plexara Desktop']]);
});

test('refuses permissions', async ({ page }) => {
  const states = await page.evaluate(async () => {
    const names = ['camera', 'microphone', 'geolocation', 'notifications'] as PermissionName[];
    const answers = await Promise.all(names.map((name) => navigator.permissions.query({ name })));
    return answers.map((answer) => answer.state);
  });

  expect(states).toEqual(['denied', 'denied', 'denied', 'denied']);
});

test('a second start shows the window that is open', async ({ app, page, dataDirectory }) => {
  await expect(page).toHaveTitle('Plexara Desktop');
  // Asked of the calls: whether a window is minimized depends on the window manager.
  const window = await app.evaluateHandle(({ BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    if (window === undefined) throw new Error('the app has no window');
    const calls: string[] = [];
    window.isMinimized = () => true;
    window.restore = () => calls.push('restore');
    window.focus = () => calls.push('focus');
    return { calls };
  });
  const executable = await app.evaluate(() => process.execPath);

  const second = spawn(executable, ['.', ...testArguments(dataDirectory)], { stdio: 'ignore' });
  const [code] = (await once(second, 'exit')) as [number | null];

  expect(code).toBe(0);
  await expect.poll(() => window.evaluate(({ calls }) => calls)).toEqual(['restore', 'focus']);
  expect(app.windows()).toHaveLength(1);
});
