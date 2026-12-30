import { spawn } from 'node:child_process';
import { once } from 'node:events';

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
  await expect(page.getByRole('heading')).toHaveText('Plexara Desktop');
  await expect(page.locator('body')).toHaveCSS('display', 'grid'); // the stylesheet loaded
  expect(app.windows()).toHaveLength(1);
  expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(dataDirectory);
});

test('gives the page a sandbox and nothing of Node.js or Electron', async ({ app, page }) => {
  const sandboxed = await app.evaluate(({ app, webContents }) => {
    const ids = webContents.getAllWebContents().map((contents) => contents.getOSProcessId());
    return app
      .getAppMetrics()
      .filter((metric) => ids.includes(metric.pid))
      .map((metric) => metric.sandboxed);
  });
  // Electron reports this on macOS and Windows only.
  expect(sandboxed).toEqual([process.platform === 'linux' ? undefined : true]);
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
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.minimize();
  });
  const executable = await app.evaluate(() => process.execPath);

  const second = spawn(executable, ['.', ...testArguments(dataDirectory)], { stdio: 'ignore' });
  const [code] = (await once(second, 'exit')) as [number | null];

  expect(code).toBe(0);
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => window.isMinimized()),
      ),
    )
    .toEqual([false]);
});
