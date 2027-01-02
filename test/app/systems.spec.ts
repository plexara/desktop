import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';

import {
  addSystem,
  catchMenus,
  choose,
  findPortal,
  findWindow,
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
  const logo = page.locator('.title img');
  await expect(logo).toHaveAttribute('src', /^logo\//); // its own, and not the one of the app
  await expect
    .poll(() => logo.evaluate((it: HTMLImageElement) => it.naturalWidth))
    .toBeGreaterThan(0);
  expect(acme.devices.size).toBe(1);
});

test('adds systems by an address that the person types', async ({ app, page, acme }) => {
  const field = page.getByLabel('Address');
  await expect(field).toBeFocused();
  await field.fill('our data');
  await field.press('Enter');
  await expect(page.getByText('The app cannot use this address.')).toBeVisible();
  await expect(field).toHaveValue('our data');
  await expect(field).toBeFocused();
  await field.fill(`${acme.origin}/portal/inbox?item=7`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('.address')).toHaveText(new URL(acme.origin).host);
  await expect(page.getByText('Anybody can send you a link')).toHaveCount(0);
  expect(acme.requests).toEqual([]); // nothing is asked before the person agrees
  await page.getByLabel('Name of the tab').fill('ACME');
  await page.getByRole('button', { name: 'Add and sign in' }).click();
  await openLink(app, await signInWithBrowser(app));
  await expect.poll(() => visiblePages(app)).toEqual([`${acme.origin}/portal/`]);

  // The page of a system has the keyboard, and the app's own screen takes it.
  const other = await startStandIn('Example');
  await addSystem(app, page, other, 'Example');
  const plus = page.getByRole('button', { name: 'Add a system' });
  await plus.click();
  await expect(page.getByRole('heading')).toHaveText('Add a system');
  await expect(field).toBeFocused();
  expect(await visiblePages(app)).toEqual([]);
  await expect(page.locator('.tab.active')).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => visiblePages(app)).toEqual([`${other.origin}/portal/`]);
  await plus.click();
  await field.fill(acme.origin); // it is there already
  await field.press('Enter');
  await expect.poll(() => visiblePages(app)).toEqual([`${acme.origin}/portal/`]);
  await other.close();
});

test('ends a rename when the person adds a system', async ({ app, page, acme }) => {
  await catchMenus(app);
  await addSystem(app, page, acme);
  await page.getByRole('button', { name: 'ACME' }).click();
  await choose(app, 'Rename…');
  await expect(page.getByLabel('Name of the tab')).toBeFocused();
  await page.keyboard.type('Data');
  await startAdding(app);
  await expect(page.getByLabel('Address')).toBeFocused();
  await page.keyboard.type('data.example.com');
  await expect(page.getByLabel('Address')).toHaveValue('data.example.com');
  await expect(page.getByRole('button', { name: 'Data' })).toBeVisible();
});

test('gives the keyboard to what is in sight', async ({ app, page, acme }) => {
  test.skip(
    process.platform === 'darwin' && process.env['CI'] === undefined,
    'on macOS it takes the keyboard from the person at the computer',
  );
  await addSystem(app, page, acme);
  const portal = await findPortal(app, acme);
  /** What has the keyboard when this window has it, which the tests beside this one take too. */
  const findKeyboard = () =>
    app.evaluate((electron) => {
      if (process.platform === 'darwin') electron.app.focus({ steal: true });
      // Not when it has the focus: the app then gives the keyboard away once more.
      const window = electron.BrowserWindow.getAllWindows()[0];
      if (window?.isFocused() === false) window.focus();
      const all = electron.webContents.getAllWebContents().filter((it) => it.isFocused());
      return all.map((it) => it.getURL().split('//')[0]); // empty while it loads
    });
  await expect.poll(findKeyboard).toEqual(['http:']); // since the sign-in
  await startAdding(app);
  await expect(page.getByLabel('Address')).toBeFocused();
  await expect.poll(findKeyboard).toEqual(['plexara-desktop:']);

  // The page that is out of sight goes on by itself.
  await portal.reload();
  await portal.evaluate(() => {
    location.assign('/portal/inbox');
  });
  await portal.waitForURL('**/inbox');
  await portal.evaluate(() => {
    window.focus();
  });
  await page.waitForTimeout(300);
  await expect.poll(findKeyboard).toEqual(['plexara-desktop:']);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(findKeyboard).toEqual(['http:']);
  await portal.reload(); // the page in sight keeps it
  await page.waitForTimeout(300);
  await expect.poll(findKeyboard).toEqual(['http:']);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close();
  });
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
    .toBe(0);
  await app.evaluate((electron) => electron.app.emit('second-instance', {}, ['app'], '', null));
  await expect.poll(findKeyboard).toEqual(['http:']);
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
  const page = await findWindow(first);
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
  const names = (await findWindow(second)).locator('.tab .name');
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
  const portal = await addSystem(first, await findWindow(first), acme);
  const count = () => acme.requests.filter((request) => request.endsWith('/renew')).length;
  const before = count();
  acme.renewalTime = 1500;
  await portal.evaluate(() => {
    location.href = '/portal/auth/login';
  });
  await expect.poll(count).toBe(before + 1);
  // A person who starts the app in this moment gets it as soon as it has ended.
  await first.evaluate(({ app }) => {
    app.relaunch = () => process.stderr.write('STARTS AGAIN');
    app.once('will-quit', () => {
      setImmediate(() => app.emit('second-instance', {}, ['app'], '', null));
    });
  });
  let output = '';
  first.process().stderr?.on('data', (data: Buffer) => (output += data.toString()));
  await first.close();
  expect(output).toContain('STARTS AGAIN');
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

test('goes back to what the person had open, in each system by itself', async ({
  app,
  page,
  acme,
}) => {
  const back = page.getByRole('button', { name: 'Back' });
  const forward = page.getByRole('button', { name: 'Forward' });
  await expect(page.getByRole('heading')).toHaveText('Add your first system');
  await expect(back).toBeHidden();
  const portal = await addSystem(app, page, acme);
  await expect(back).toBeDisabled();
  await expect(forward).toBeDisabled();

  // As the portal goes from a chat to a page that it names, and then to one that loads.
  await portal.evaluate(() => {
    history.pushState(null, '', '/portal/chat/1#last');
    history.pushState(null, '', '/portal/knowledge/2');
  });
  await expect(back).toBeEnabled();
  await portal.evaluate(() => {
    location.assign('/portal/inbox');
  });
  await portal.waitForURL('**/portal/inbox');
  await expect(forward).toBeDisabled();
  await back.click();
  await portal.waitForURL('**/portal/knowledge/2');
  await back.click();
  await portal.waitForURL('**/portal/chat/1#last');
  await forward.click();
  await portal.waitForURL('**/portal/knowledge/2');
  await expect(forward).toBeEnabled();

  const other = await startStandIn('Other');
  try {
    await addSystem(app, page, other, 'Other');
    await expect(back).toBeDisabled();
    await expect(forward).toBeDisabled();
    await page.getByRole('button', { name: 'ACME' }).click();
    await expect(back).toBeEnabled();
    await expect(forward).toBeEnabled();
    await page.getByRole('button', { name: 'Add a system' }).click();
    await expect(back).toBeDisabled(); // there is no page in sight
  } finally {
    await other.close();
  }
});

test('goes back in a frame of the page, as after a link in a report', async ({
  app,
  page,
  acme,
}) => {
  const portal = await addSystem(app, page, acme);
  const back = page.getByRole('button', { name: 'Back' });
  const forward = page.getByRole('button', { name: 'Forward' });
  await portal.evaluate(async () => {
    const frame = document.createElement('iframe');
    frame.src = '/portal/logo.svg';
    const loaded = new Promise((resolve) => (frame.onload = resolve));
    document.body.append(frame);
    await loaded;
  });
  const frame = portal.frames()[1];
  await expect(back).toBeDisabled();
  await frame?.evaluate(() => {
    location.hash = '#chapter-2';
  });
  await expect(back).toBeEnabled();
  await back.click();
  await expect.poll(() => frame?.url()).toBe(`${acme.origin}/portal/logo.svg`);
  await expect(back).toBeDisabled();
  await expect(forward).toBeEnabled();
  expect(portal.url()).toBe(`${acme.origin}/portal/`);
});

test('goes back with the button on the side of a mouse', async ({ app, page, acme }) => {
  const portal = await addSystem(app, page, acme);
  await portal.evaluate(() => {
    history.pushState(null, '', '/portal/chat/1');
    history.pushState(null, '', '/portal/knowledge/2');
  });
  const session = await portal.context().newCDPSession(portal);
  const at = { x: 50, y: 50, clickCount: 1 };
  const press = async (button: 'back' | 'forward') => {
    await session.send('Input.dispatchMouseEvent', { ...at, type: 'mousePressed', button });
    await session.send('Input.dispatchMouseEvent', { ...at, type: 'mouseReleased', button });
  };
  await press('back');
  await portal.waitForURL('**/portal/chat/1');
  await press('forward');
  await portal.waitForURL('**/portal/knowledge/2');
});

test('opens a link to a new tab where it is, and Back returns from it', async ({
  app,
  page,
  acme,
}) => {
  acme.routes['GET /portal/file'] = (_request, response) => {
    response.writeHead(200, { 'Content-Disposition': 'attachment; filename=a.csv' }).end('a,b');
  };
  const portal = await addSystem(app, page, acme);
  await portal.evaluate(() => {
    history.pushState(null, '', '/portal/chat/1');
    document.body.insertAdjacentHTML(
      'beforeend',
      `<a href="/portal/resources/1" target="_blank" rel="noopener">Picture</a>
       <a href="/portal/file" target="_blank" rel="noopener">File</a>`,
    );
  });
  // A file that is saved leaves the page where it is.
  const saved = app.evaluate(
    ({ session, webContents }) =>
      new Promise<string>((resolve) => {
        const page = webContents.getAllWebContents().find((it) => it.getURL().startsWith('http'));
        (page?.session ?? session.defaultSession).once('will-download', (event, item) => {
          event.preventDefault();
          resolve(item.getURL());
        });
      }),
  );
  await portal.getByText('File').click();
  expect(await saved).toBe(`${acme.origin}/portal/file`);
  await expect(portal.getByText('Picture')).toBeVisible();

  await portal.getByText('Picture').click();
  await portal.waitForURL('**/portal/resources/1');
  expect(app.windows()).toHaveLength(2);
  await page.getByRole('button', { name: 'Back' }).click();
  await portal.waitForURL('**/portal/chat/1');

  // With the key held it has a window of its own.
  const opening = app.waitForEvent('window');
  await portal.evaluate(() => {
    document.body.innerHTML = '<a href="/portal/" target="_blank" rel="noopener">Start</a>';
  });
  await portal.getByText('Start').click({ modifiers: ['ControlOrMeta'] });
  await expect((await opening).getByRole('heading')).toHaveText('ACME');
  expect(portal.url()).toBe(`${acme.origin}/portal/chat/1`);
});

test('opens a second window of a system, which is confined like the first', async ({
  app,
  page,
  acme,
}) => {
  const portal = await addSystem(app, page, acme);
  const opening = app.waitForEvent('window');
  await portal.evaluate(() => {
    window.open('/portal/', '_blank', 'popup,noopener');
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

// Elsewhere the app does not check the spelling.
if (process.platform === 'darwin') {
  test('suggests the right spelling of a word', async ({ dataDirectory, acme }) => {
    const app = await launch(dataDirectory, '-AppleLanguages', '(en-US)');
    await catchMenus(app);
    const portal = await addSystem(app, await findWindow(app), acme);
    await portal.evaluate(() => {
      document.body.innerHTML = '<textarea aria-label="Message" style="font-size: 30px">';
    });
    const field = portal.getByLabel('Message');
    await field.click();
    // By itself this word looks to macOS like one of another language.
    await portal.keyboard.type('presense and when to send it. ');
    await expect(async () => {
      await field.click({ button: 'right', position: { x: 60, y: 20 } });
      expect(await choose(app, 'presence')).toContain('presence');
    }).toPass();
    await expect(field).toHaveValue('presence and when to send it. ');
    await app.close();
  });
}

/** Chooses the item of the menu at the top, which has a shortcut. */
function startAdding(app: ElectronApplication): Promise<void> {
  return app.evaluate(({ Menu }) => {
    const items = Menu.getApplicationMenu()?.items.flatMap((it) => it.submenu?.items ?? []);
    items?.find((it) => it.label === 'Add a System…')?.click();
  });
}
