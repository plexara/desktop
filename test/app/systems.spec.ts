import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect } from '@playwright/test';

import {
  addSystem,
  findPortal,
  launch,
  openLink,
  setupLink,
  signInWithBrowser,
  takeOpened,
  test,
  visiblePages,
} from './start.ts';
import { startStandIn } from '../stand-in/server.ts';

test('adds a system from its setup link, signs in and shows the portal', async ({
  app,
  page,
  acme,
}) => {
  await expect(page.getByRole('heading')).toHaveText('Add your first system');
  await openLink(app, setupLink(acme));

  await expect(page.getByRole('heading')).toHaveText('Do you want to add this system?');
  await expect(page.locator('.address')).toHaveText(new URL(acme.origin).host);
  expect(acme.requests).toEqual([]); // nothing is asked before the person agrees
  await page.getByLabel('Name of the tab').fill('Our data');
  await page.getByRole('button', { name: 'Add and sign in' }).click();
  await expect(page.getByRole('heading')).toHaveText('Finish in your browser');
  await openLink(app, await signInWithBrowser(app));

  await expect.poll(() => visiblePages(app)).toEqual([`${acme.origin}/portal/`]);
  await expect(page.getByRole('button', { name: 'Our data' })).toBeVisible();
  const logo = page.locator('.tab img');
  await expect(logo).toHaveAttribute('src', /^logo\//); // its own, and not the one of the app
  await expect
    .poll(() => logo.evaluate((it: HTMLImageElement) => it.naturalWidth))
    .toBeGreaterThan(0);
  expect(acme.devices.size).toBe(1);
});

test('adds nothing when the person cancels, or when the address is not ready', async ({
  app,
  page,
  acme,
}) => {
  await openLink(app, setupLink(acme));
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading')).toHaveText('Add your first system');
  expect(acme.requests).toEqual([]);

  acme.branding = { portal_title: 'ACME' };
  await openLink(app, setupLink(acme));
  await page.getByRole('button', { name: 'Add and sign in' }).click();
  await expect(page.getByRole('heading')).toHaveText('This system is too old for the app');
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('heading')).toHaveText('Add your first system');
  expect(await takeOpened(app)).toEqual([]);
});

test('keeps systems, their order and their sign-ins for the next start', async ({
  dataDirectory,
  acme,
}) => {
  const other = await startStandIn('Example');
  const first = await launch(dataDirectory);
  const page = await first.firstWindow();
  await addSystem(first, page, acme);
  await addSystem(first, page, other, 'Example');
  await expect.poll(() => visiblePages(first)).toEqual([`${other.origin}/portal/`]);
  await page.getByRole('button', { name: 'ACME' }).click();
  await expect.poll(() => visiblePages(first)).toEqual([`${acme.origin}/portal/`]);
  await first.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setBounds({ x: 40, y: 60, width: 900, height: 620 });
  });
  await first.close();
  // Nothing was cut off, and the credential is the one that the system expects next.
  const left = await readdir(dataDirectory);
  expect(left.filter((name) => name.endsWith('.next'))).toEqual([]);
  expect(await readFile(join(dataDirectory, 'window.json'), 'utf8')).toContain('"width":900');

  const second = await launch(dataDirectory);
  const names = (await second.firstWindow()).locator('.tab .name');
  await expect(names).toHaveText(['ACME', 'Example']);
  if (process.platform !== 'linux') {
    await expect.poll(() => visiblePages(second)).toEqual([`${acme.origin}/portal/`]);
  }
  expect(await takeOpened(second)).toEqual([]);
  await second.close();
  await other.close();
});

test('ends only when a renewal that is running has left its credential', async ({
  dataDirectory,
  acme,
}) => {
  test.skip(process.platform === 'linux', 'without a key store no credential is kept');
  const first = await launch(dataDirectory);
  const portal = await addSystem(first, await first.firstWindow(), acme);
  const count = () => acme.requests.filter((request) => request.endsWith('/renew')).length;
  const before = count();
  acme.renewalTime = 1000;
  await portal.evaluate(() => {
    location.href = '/portal/auth/login';
  });
  await expect.poll(count).toBe(before + 1);
  await first.close();
  for (const device of acme.devices) delete device.previous; // its minute is over
  acme.renewalTime = 0;

  const second = await launch(dataDirectory);
  await expect.poll(() => visiblePages(second)).toEqual([`${acme.origin}/portal/`]);
  await second.close();
});

test('keeps no credential in the open', async ({ app, page, acme, dataDirectory }) => {
  await addSystem(app, page, acme);
  const [device] = acme.devices;
  const names = await readdir(dataDirectory);
  // Linux without a key store writes none, and the tests run without one.
  expect(names.includes('sign-ins.json')).toBe(process.platform !== 'linux');
  const files = await Promise.all(
    names
      .filter((name) => name.endsWith('.json'))
      .map((name) => readFile(join(dataDirectory, name), 'utf8')),
  );
  expect(device?.credential).toBeDefined();
  expect(files.join('')).not.toContain(device?.credential);
});

test('keeps the storage of two systems apart', async ({ app, page, acme }) => {
  const other = await startStandIn('Example');
  const first = await addSystem(app, page, acme);
  const second = await addSystem(app, page, other, 'Example');
  const cookies = await app.evaluate(async ({ webContents }) =>
    Promise.all(
      webContents
        .getAllWebContents()
        .filter((contents) => contents.getURL().startsWith('http'))
        .map(async (contents) => (await contents.session.cookies.get({ name: 'session' })).length),
    ),
  );
  // Both are at 127.0.0.1, where a shared store would hold one cookie for the two.
  expect(cookies).toEqual([1, 1]);
  await first.evaluate(() => {
    localStorage.setItem('mark', '1');
  });
  expect(await second.evaluate(() => localStorage.getItem('mark'))).toBeNull();
  await other.close();
});

test('renews a cookie that has ended without asking the person', async ({ app, page, acme }) => {
  const portal = await addSystem(app, page, acme);
  acme.expireCookies();
  await portal.evaluate(() => {
    location.href = '/portal/auth/login?return_to=%2Fportal%2F';
  });
  await expect.poll(() => acme.requests.filter((it) => it.endsWith('/renew')).length).toBe(2);
  await expect.poll(() => visiblePages(app)).toEqual([`${acme.origin}/portal/`]);
  expect(acme.requests).not.toContain('GET /portal/auth/login');
  expect(await takeOpened(app)).toEqual([]);
});

test('asks for a sign-in when the system removed this computer', async ({ app, page, acme }) => {
  const portal = await addSystem(app, page, acme);
  acme.devices.clear();
  await portal.evaluate(() => {
    location.href = '/portal/auth/login';
  });
  await expect(page.getByRole('heading')).toHaveText('Sign in to ACME');
  expect(await visiblePages(app)).toEqual([]);
  expect(await takeOpened(app)).toEqual([]); // the browser opens only when the person asks
});

test('ignores a sign-in that it did not begin', async ({ app, page, acme }) => {
  await openLink(app, setupLink(acme));
  await page.getByRole('button', { name: 'Add and sign in' }).click();
  await expect(page.getByRole('heading')).toHaveText('Finish in your browser');
  const forged = new URLSearchParams({ v: '1', url: acme.origin, state: 'forged', code: 'forged' });
  await openLink(app, `plexara://auth?${forged.toString()}`);

  await expect(page.getByRole('heading')).toHaveText('Finish in your browser');
  expect(acme.requests).not.toContain('POST /portal/auth/desktop/session');
  await openLink(app, await signInWithBrowser(app)); // the real one still works
  await findPortal(app, acme);
});

test('sends other addresses to the browser, and gives a system only what it uses', async ({
  app,
  page,
  acme,
}) => {
  const portal = await addSystem(app, page, acme);
  await portal.evaluate(() => {
    window.open('https://example.com/docs', '_blank', 'noopener');
    window.open('file:///etc/passwd');
    window.open('plexara://connect?v=1&url=https://evil.example.com');
  });
  await expect.poll(() => takeOpened(app)).toEqual(['https://example.com/docs']);
  await portal.evaluate(() => {
    setTimeout(() => {
      location.href = 'https://example.com/leave';
    });
  });
  await expect.poll(() => takeOpened(app)).toEqual(['https://example.com/leave']);
  expect(await visiblePages(app)).toEqual([`${acme.origin}/portal/`]);
  const given = await portal.evaluate(async () => {
    const names = ['camera', 'geolocation', 'notifications'] as PermissionName[];
    const states = await Promise.all(names.map((name) => navigator.permissions.query({ name })));
    return [...states.map((it) => it.state), 'shell' in window, 'require' in window];
  });
  expect(given).toEqual(['denied', 'denied', 'denied', false, false]);
});

test('saves a file that the page offers, and copies text', async ({
  app,
  page,
  acme,
  dataDirectory,
}) => {
  const portal = await addSystem(app, page, acme);
  const path = join(dataDirectory, 'report.csv');
  const download = await app.evaluateHandle(({ webContents }, savePath) => {
    const contents = webContents.getAllWebContents().find((it) => it.getURL().startsWith('http'));
    return {
      state: new Promise<string>((resolve) => {
        contents?.session.once('will-download', (_event, item) => {
          item.setSavePath(savePath); // in the place of the person, who is asked
          item.once('done', (_done, state) => {
            resolve(state);
          });
        });
      }),
    };
  }, path);
  await portal.evaluate(() => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(['a,b']));
    link.download = 'report.csv';
    link.click();
  });
  expect(await download.evaluate(({ state }) => state)).toBe('completed');
  expect(await readFile(path, 'utf8')).toBe('a,b');

  const states = await portal.evaluate(async () => {
    const names = ['clipboard-write', 'clipboard-read'] as string[] as PermissionName[];
    const answers = await Promise.all(names.map((name) => navigator.permissions.query({ name })));
    return answers.map((answer) => answer.state);
  });
  expect(states).toEqual(['granted', 'denied']);
});

test('opens a second window of a system, which is confined like the first', async ({
  app,
  page,
  acme,
}) => {
  const portal = await addSystem(app, page, acme);
  const opening = app.waitForEvent('window');
  await portal.evaluate(() => {
    window.open('/portal/', '_blank', 'noopener');
  });
  const second = await opening;
  await expect(second.getByRole('heading')).toHaveText('ACME');
  await second.evaluate(() => {
    window.open('https://example.com/two');
    setTimeout(() => {
      location.href = 'https://example.com/three';
    });
  });
  await expect.poll(() => takeOpened(app).then((all) => all.length)).toBeGreaterThan(0);
  expect(second.url()).toBe(`${acme.origin}/portal/`);
});

test('says when a system does not answer, and opens it when it does again', async ({
  app,
  page,
  acme,
}) => {
  const portal = await addSystem(app, page, acme);
  const port = Number(new URL(acme.origin).port);
  await acme.close();
  await portal.evaluate(() => {
    setTimeout(() => {
      location.reload();
    });
  });
  await expect(page.getByRole('heading')).toHaveText('ACME does not answer');
  const again = await startStandIn('ACME', port);
  for (const device of acme.devices) again.devices.add(device);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => visiblePages(app)).toEqual([`${acme.origin}/portal/`]);
  await again.close();
});

test('puts the tabs that do not fit in a menu', async ({ dataDirectory, acme }) => {
  const systems = Array.from({ length: 14 }, (_, place) => ({
    id: `${String(place).padStart(8, '0')}-0000-4000-8000-000000000000`,
    origin: `https://system-${String(place)}.example.com`,
    name: `System number ${String(place)}`,
  }));
  await writeFile(join(dataDirectory, 'systems.json'), JSON.stringify({ version: 1, systems }));
  const app = await launch(dataDirectory);
  const page = await app.firstWindow();
  await expect(page.getByRole('button', { name: /^\d+ more$/ })).toBeVisible();
  await expect(page.getByRole('heading')).toHaveText('Sign in to System number 0');
  expect(await page.locator('.tab:visible').count()).toBeLessThan(14);
  expect(acme.requests).toEqual([]);
  await app.close();
});
