import { expect } from '@playwright/test';
import type { ElectronApplication, Frame, Page } from '@playwright/test';

import type { PlexaraDesktop } from '../../src/shared/portal.ts';
import { startStandIn } from '../stand-in/server.ts';

import {
  addSystem,
  catchMenus,
  choose,
  findWindow,
  openLink,
  setupLink,
  test,
  visiblePages,
} from './start.ts';

type Portal = typeof globalThis & { plexaraDesktop: PlexaraDesktop };

const hasBridge = (page: Page | Frame) => page.evaluate(() => 'plexaraDesktop' in window);

/** Has the app think that some time has passed. */
const passTime = (app: ElectronApplication, wait: number) =>
  app.evaluate((_electron, more) => {
    for (const clock of [Date, performance]) {
      const now = clock.now.bind(clock);
      clock.now = () => now() + more;
    }
  }, wait);

/** Keeps the notifications, which the person at this computer has no use for. */
async function catchNotifications(app: ElectronApplication) {
  await app.evaluate(({ Notification }) => {
    const shown: Electron.Notification[] = [];
    Object.assign(globalThis, { shown });
    // A computer that runs the checks may have nothing that shows them.
    Notification.isSupported = () => true;
    Notification.prototype.show = function () {
      shown.push(this);
    };
  });
  type Kept = typeof globalThis & { shown: Electron.Notification[] };
  return {
    texts: () =>
      app.evaluate(() =>
        (globalThis as Kept).shown.map(({ title, subtitle, body }) =>
          [title, subtitle, body].filter((text) => text !== '').join('\n'),
        ),
      ),
    click: (place: number) =>
      app.evaluate((_electron, at) => (globalThis as Kept).shown[at]?.emit('click'), place),
  };
}

const closeWindow = async (app: ElectronApplication) => {
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close();
  });
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
    .toBe(0);
};

test('gives its interface to the pages of the portal, and to nothing else', async ({
  app,
  page,
  acme,
}) => {
  const other = await startStandIn('Example');
  const send = (body: string, headers = {}): (typeof acme.routes)[string] => {
    return (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html', ...headers }).end(body);
    };
  };
  acme.routes['GET /portal/frames'] = send(
    `<iframe name="same" src="/portal/"></iframe>
     <iframe name="written" srcdoc="<p>Written here</p>"></iframe>
     <iframe name="boxed" sandbox="allow-scripts" src="/portal/plain"></iframe>
     <iframe name="other" src="${other.origin}/portal/plain"></iframe>`,
  );
  for (const system of [acme, other]) {
    system.routes['GET /portal/plain'] = send('<p>Plain</p>');
  }
  acme.routes['GET /portal/boxed'] = send('<p>Boxed</p>', {
    'Content-Security-Policy': 'sandbox allow-scripts',
  });
  acme.routes['GET /elsewhere'] = send('<p>Elsewhere</p>');
  // Under the address of the portal, and written by anybody.
  acme.routes['GET /portal/view/token'] = send('<p>Shared</p>');
  acme.routes['GET /portal/refs/a/report.html'] = send('<p>Stored</p>');

  const portal = await addSystem(app, page, acme);
  expect(await hasBridge(portal)).toBe(true);
  expect(await portal.evaluate(() => (globalThis as Portal).plexaraDesktop.version)).toBe(1);
  expect(await hasBridge(page)).toBe(false);

  const opening = app.waitForEvent('window');
  await portal.evaluate(() => void window.open('/portal/plain', '_blank', 'popup,noopener'));
  const second = await opening;
  await expect(second.locator('p')).toHaveText('Plain');
  expect(await hasBridge(second)).toBe(true);

  await portal.goto(`${acme.origin}/portal/frames`);
  expect(await hasBridge(portal)).toBe(true);
  for (const name of ['same', 'written', 'boxed', 'other']) {
    const frame = portal.frame({ name });
    if (frame === null) throw new Error(`there is no frame ${name}`);
    await expect(frame.locator('p').first(), name).toBeVisible();
    expect(await hasBridge(frame), name).toBe(false);
  }
  const others = [
    '/portal/boxed',
    '/elsewhere',
    '/portal/view/token',
    '/portal/refs/a/report.html',
  ];
  for (const path of others) {
    await portal.goto(acme.origin + path);
    expect(await hasBridge(portal), path).toBe(false);
  }
  await other.close();
});

test('renews for the page, which learns whether it worked and nothing more', async ({
  app,
  page,
  acme,
}) => {
  const portal = await addSystem(app, page, acme);
  const ask = () =>
    portal.evaluate(async () => {
      const isRenewed = await (globalThis as Portal).plexaraDesktop.renewSession();
      return [isRenewed, (await fetch('/api/v1/portal/me')).status];
    });
  await passTime(app, 20_000);
  acme.expireCookies();
  expect(await ask()).toEqual([true, 200]);
  await passTime(app, 20_000);
  acme.devices.clear();
  const answer = ask().catch(() => 'its page has ended');
  await expect(page.getByRole('heading')).toHaveText('Sign in to ACME');
  expect(await answer).not.toEqual([true, 200]);
});

test('counts on the tabs and on the icon, until the person signs out', async ({
  app,
  page,
  acme,
}) => {
  await catchMenus(app);
  const other = await startStandIn('Example');
  const first = await addSystem(app, page, acme);
  await first.getByRole('button', { name: 'One more unread' }).click();
  await expect(page.locator('.title')).toHaveAccessibleName('ACME, 1 unread');
  const second = await addSystem(app, page, other, 'Example');
  await second.evaluate(() => {
    (globalThis as Portal).plexaraDesktop.setUnread(120);
  });
  await expect(page.locator('.tab .count:visible')).toHaveText(['1', '99+']);
  await expect(page.locator('.tab').nth(1)).toHaveAccessibleName('Example, 120 unread');
  const badge = () => app.evaluate(({ app }) => app.getBadgeCount());
  if (process.platform === 'darwin') expect(await badge()).toBe(121);

  await page.locator('.tab').nth(1).click({ button: 'right' });
  await choose(app, 'Sign Out');
  await expect(page.getByRole('heading')).toHaveText('Sign in to Example');
  await expect(page.locator('.tab .count:visible')).toHaveText(['1']);
  if (process.platform === 'darwin') expect(await badge()).toBe(1);
  await other.close();
});

// On macOS the app is in the Dock, and has no icon beside the clock.
if (process.platform !== 'darwin') {
  test('counts on the icon beside the clock', async ({ app, page, acme }) => {
    await app.evaluate(({ Tray }) => {
      const tips: string[] = [];
      Object.assign(globalThis, { tips });
      Tray.prototype.setToolTip = (tip) => void tips.push(tip);
    });
    const portal = await addSystem(app, page, acme);
    await portal.evaluate(() => {
      (globalThis as Portal).plexaraDesktop.setUnread(3);
    });
    const tips = () => app.evaluate(() => (globalThis as unknown as { tips: string[] }).tips);
    await expect.poll(tips).toEqual(['Plexara Desktop, 3 unread']);
  });
}

test('takes a click during which a count changes', async ({ app, page, acme }) => {
  await catchMenus(app);
  const other = await startStandIn('Example');
  const portal = await addSystem(app, page, acme);
  /** Presses, has the count change, and lets go. */
  const click = async (place: string, count: number, change: () => Promise<void>) => {
    const box = await page.locator(place).boundingBox();
    if (box === null) throw new Error(`there is no ${place}`);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await change();
    await expect(page.locator(`${place} .count`)).toHaveText(String(count));
    await page.mouse.up();
  };
  const count = (of: Page, unread: number) => () =>
    of.evaluate((value) => {
      (globalThis as Portal).plexaraDesktop.setUnread(value);
    }, unread);

  await click('.title', 3, count(portal, 3));
  expect(await choose(app, '')).toContain('Rename…');

  const second = await addSystem(app, page, other, 'Example');
  await expect(page.locator('.tab.active .name')).toHaveText('Example');
  await click('.tab:first-child', 12, count(portal, 12));
  await expect(page.locator('.tab.active .name')).toHaveText('ACME');
  await click('.tab:nth-child(2)', 1, count(second, 1));
  await expect(page.locator('.tab.active .name')).toHaveText('Example');

  // The same when the whole bar is drawn again, here with a tab for a system that is added.
  const third = await startStandIn('Third');
  await click('.tab:first-child', 12, async () => {
    await openLink(app, setupLink(third, 'Third'));
    await expect(page.getByRole('heading')).toHaveText('Do you want to add this system?');
  });
  await expect(page.locator('.tab.active .name')).toHaveText('ACME');
  await expect(page.locator('.tab')).toHaveCount(2);
  await other.close();
  await third.close();
});

test('opens a path that differs from the page only after its #', async ({ app, page, acme }) => {
  const notifications = await catchNotifications(app);
  let isDown = false;
  acme.routes['GET /portal/plain'] = (_request, response) => {
    response.writeHead(isDown ? 503 : 200, { 'Content-Type': 'text/html' }).end('<p>Plain</p>');
  };
  const asked = () => acme.requests.filter((request) => request === 'GET /portal/plain').length;
  const portal = await addSystem(app, page, acme);
  await portal.goto(`${acme.origin}/portal/plain`);
  const notify = (path: string) =>
    portal.evaluate((it) => {
      (globalThis as Portal).plexaraDesktop.notify({ id: it, title: 'Ana', body: '', path: it });
    }, path);
  await notify('/portal/plain#a');
  await notify('/portal/plain#b');
  await expect.poll(() => notifications.texts()).toHaveLength(2);

  // Twice the same one, which leads to where the page is already.
  for (const [place, part] of [
    [0, '#a'],
    [1, '#b'],
    [1, '#b'],
  ] as const) {
    const before = asked();
    await notifications.click(place);
    await expect.poll(asked).toBe(before + 1);
    await expect.poll(() => visiblePages(app)).toEqual([`${acme.origin}/portal/plain${part}`]);
    await expect(portal.locator('p')).toHaveText('Plain');
  }
  isDown = true;
  await notifications.click(0);
  await expect(page.getByRole('heading')).toHaveText('ACME does not answer');
  isDown = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => visiblePages(app)).toEqual([`${acme.origin}/portal/plain#a`]);
  await expect(portal.locator('p')).toHaveText('Plain');
});

test('opens what a notification is about, also when the window is closed', async ({
  app,
  page,
  acme,
}) => {
  const notifications = await catchNotifications(app);
  const other = await startStandIn('Example');
  const portal = await addSystem(app, page, acme);
  await addSystem(app, page, other, 'Example');
  await expect.poll(() => visiblePages(app)).toEqual([`${other.origin}/portal/`]);

  await closeWindow(app);
  await portal.evaluate(() => {
    const { plexaraDesktop } = globalThis as Portal;
    const alert = { id: '1', title: 'Ana mentioned you', body: 'In a report' };
    plexaraDesktop.notify({ ...alert, path: '/portal/?item=7' });
    plexaraDesktop.notify({ ...alert, path: '/portal/?item=7' });
    plexaraDesktop.notify({ ...alert, id: '2', path: 'https://example.com/' });
  });
  await expect.poll(() => notifications.texts()).toEqual(['ACME\nAna mentioned you\nIn a report']);
  await notifications.click(0);
  await expect(portal.locator('#opened')).toHaveText('Opened /portal/?item=7');
  await expect.poll(() => visiblePages(app)).toEqual([`${acme.origin}/portal/`]);
  await expect((await findWindow(app)).locator('.tab.active .name')).toHaveText('ACME');
  await other.close();
});
