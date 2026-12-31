import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

import {
  addSystem,
  catchMenus,
  choose,
  launch,
  openLink,
  setupLink,
  signInWithBrowser,
  takeOpened,
  test as base,
  visiblePages,
} from './start.ts';

/** An app that begins with these systems, without a sign-in at any. */
const test = base.extend<{ count: number }>({
  count: [3, { option: true }],
  app: async ({ dataDirectory, count }, use) => {
    const systems = Array.from({ length: count }, (_, place) => ({
      id: `${String(place).padStart(8, '0')}-0000-4000-8000-000000000000`,
      origin: `https://system-${String(place)}.example.com`,
      name: `System number ${String(place)}`,
    }));
    await writeFile(join(dataDirectory, 'systems.json'), JSON.stringify({ version: 1, systems }));
    const app = await launch(dataDirectory);
    await catchMenus(app);
    await use(app);
    await app.close();
  },
});

const names = (page: Page) => page.locator('.tab .name');
const all = ['System number 0', 'System number 1', 'System number 2'];

test('renames a tab from its menu', async ({ app, page }) => {
  const field = page.getByLabel('Name of the tab');
  const rename = async () => {
    await page.locator('.tab').first().click({ button: 'right' });
    expect(await choose(app, 'Rename…')).toContain('Remove…');
    await expect(field).toBeFocused();
  };
  await rename();
  await field.fill('Changed');
  await field.press('Escape');
  await expect(names(page)).toHaveText(all);
  await rename();
  await field.fill('Our data');
  await field.press('Enter');
  await expect(names(page)).toHaveText(['Our data', ...all.slice(1)]);
  await rename();
  await field.fill('By a click');
  await page.getByRole('heading').click();
  await expect(names(page)).toHaveText(['By a click', ...all.slice(1)]);
});

test('moves a tab by dragging it', async ({ page }) => {
  await expect(names(page)).toHaveText(all);
  await page.locator('.tab').nth(2).dragTo(page.locator('.tab').first());
  await expect(names(page)).toHaveText([all[2] ?? '', all[0] ?? '', all[1] ?? '']);
});

test.describe('with one system', () => {
  test.use({ count: 1 });

  test('has a title in the place of tabs, until there is another', async ({ app, page, acme }) => {
    const title = page.locator('.title');
    await expect(title).toHaveText('System number 0');
    await expect(page.locator('.tab')).toHaveCount(0);
    await title.click();
    expect(await choose(app, 'Rename…')).toEqual(['Rename…', 'Reload', '', 'Sign Out', 'Remove…']);
    await page.getByLabel('Name of the tab').fill('Our data');
    await page.getByLabel('Name of the tab').press('Enter');
    await expect(title).toHaveText('Our data');

    await addSystem(app, page, acme);
    await expect(names(page)).toHaveText(['Our data', 'ACME']);
    await expect(title).toHaveCount(0);
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
    });
    await page.locator('.tab').first().click({ button: 'right' });
    await choose(app, 'Remove…');
    await expect(title).toHaveText('ACME');
    await expect(page.locator('.tab')).toHaveCount(0);
  });
});

test.describe('with more tabs than fit', () => {
  test.use({ count: 14 });

  test('puts them in a menu', async ({ app, page }) => {
    const more = page.getByRole('button', { name: /^\d+ more$/ });
    await expect(more).toBeVisible();
    await expect(page.getByRole('heading')).toHaveText('Sign in to System number 0');
    const shown = await page.locator('.tab:visible').count();
    await more.click();
    const listed = await choose(app, 'System number 13');
    expect(listed).toHaveLength(14 - shown);
    await expect(page.getByRole('heading')).toHaveText('Sign in to System number 13');
    await expect(page.locator('.tab.active')).toBeVisible();
  });
});

test('warns about links, and lets the person cancel a sign-in', async ({ app, page, acme }) => {
  await openLink(app, setupLink(acme));
  await expect(page.locator('#screen')).toContainText(
    'Check that this is your organization’s address. Anybody can send you a link like this one.',
  );
  await page.getByRole('button', { name: 'Add and sign in' }).click();
  await expect(page.getByRole('heading')).toHaveText('Finish in your browser');
  expect(await takeOpened(app)).toHaveLength(1);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading')).toHaveText('Sign in to ACME');
  expect(await takeOpened(app)).toEqual([]);
});

test('takes the links of macOS, and comes back when the computer or the person does', async ({
  app,
  page,
  acme,
}) => {
  await app.evaluate(({ app }, link) => {
    app.emit('open-url', { preventDefault: () => undefined }, link);
  }, setupLink(acme));
  await expect(page.getByRole('heading')).toHaveText('Do you want to add this system?');
  await page.getByRole('button', { name: 'Add and sign in' }).click();
  await openLink(app, await signInWithBrowser(app));
  await expect.poll(() => visiblePages(app)).toEqual([`${acme.origin}/portal/`]);

  const count = () => acme.requests.filter((it) => it.endsWith('/renew')).length;
  const before = count();
  await app.evaluate(({ powerMonitor }) => powerMonitor.emit('resume'));
  await expect.poll(count).toBe(before + 1);

  test.skip(process.platform !== 'darwin', 'elsewhere the app ends with its window');
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close();
  });
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
    .toBe(0);
  await app.evaluate(({ app }) => app.emit('activate'));
  await expect.poll(() => visiblePages(app)).toEqual([`${acme.origin}/portal/`]);
});

test('reloads a page that crashed', async ({ app, page, acme }) => {
  await addSystem(app, page, acme);
  await app.evaluate(({ webContents }) => {
    const contents = webContents.getAllWebContents().find((it) => it.getURL().startsWith('http'));
    if (contents === undefined) throw new Error('the system has no page');
    // A Linux that keeps the memory of what crashed can hold the process for longer than a test.
    if (process.platform === 'linux') process.kill(contents.getOSProcessId(), 'SIGKILL');
    else contents.forcefullyCrashRenderer();
  });
  await expect(page.getByRole('heading')).toHaveText('This page stopped working');
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect.poll(() => visiblePages(app)).toEqual([`${acme.origin}/portal/`]);
});
