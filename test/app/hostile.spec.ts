import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';

import type { PlexaraDesktop } from '../../src/shared/portal.ts';
import { startStandIn } from '../stand-in/server.ts';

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

/** Ends a sign-in as a link of the portal does. */
const signOut = () => {
  setTimeout(() => {
    location.href = '/portal/auth/logout';
  });
};
const signInAgain = () => {
  setTimeout(() => {
    location.href = '/portal/auth/login';
  });
};

function isRunning(id: number): boolean {
  try {
    return process.kill(id, 0); // asks, and sends nothing
  } catch {
    return false;
  }
}

/** Answers each question about unsaved work, and counts them. */
async function answerQuestions(app: ElectronApplication, answer: 'Leave' | 'Stay') {
  await app.evaluate(({ dialog }, place) => {
    const asked = { count: 0 };
    Object.assign(globalThis, { asked });
    dialog.showMessageBoxSync = () => {
      asked.count += 1;
      return place;
    };
  }, ['Leave', 'Stay'].indexOf(answer));
  return () =>
    app.evaluate(() => (globalThis as unknown as { asked: { count: number } }).asked.count);
}

test('a page does not choose what its second windows are like, or how many', async ({
  app,
  page,
  acme,
}) => {
  const portal = await addSystem(app, page, acme);
  await portal.evaluate(() => {
    const features = 'frame=no,alwaysOnTop=yes,closable=no,movable=no,transparent=yes,width=99';
    for (let count = 0; count < 15; count += 1) window.open('/portal/', '_blank', features);
  });
  await expect.poll(() => app.windows().length).toBe(2 + 10);
  const windows = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .filter((window) => window.webContents.getURL().startsWith('http'))
      .map((window) => ({
        isFree: window.isClosable() && window.isMovable() && !window.isAlwaysOnTop(),
        width: window.getBounds().width,
        hasFrame: window.getBounds().height > window.getContentBounds().height,
      })),
  );
  // Windows makes no window wider than the screen.
  const screenWidth = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().size.width);
  const width = Math.min(1100, screenWidth);
  expect(windows).toHaveLength(10);
  for (const window of windows) expect(window).toEqual({ isFree: true, width, hasFrame: true });
});

// On Windows the app shows a picture of the number, and Electron does not say which.
if (process.platform !== 'win32') {
  test('a page does not keep a number of its own on the icon', async ({ app, page, acme }) => {
    const portal = await addSystem(app, page, acme);
    const count = () => app.evaluate(({ app }) => app.getBadgeCount());
    const forge = async () => {
      await portal.evaluate(() => navigator.setAppBadge(99));
      return count();
    };
    await expect.poll(forge, { intervals: [50] }).toBe(99); // or there is nothing to defend against
    await expect.poll(count, { timeout: 10_000 }).toBe(0);
  });
}

test('a page cannot stop the app with dialogs', async ({ app, page, acme }) => {
  const portal = await addSystem(app, page, acme);
  const opening = app.waitForEvent('window');
  await portal.evaluate(() => void window.open('/portal/', '_blank', 'popup'));
  const second = await opening;
  await expect(second.getByRole('heading')).toHaveText('ACME');
  const countDialogs = await app.evaluateHandle(({ dialog }) => {
    let count = 0;
    dialog.showMessageBox = () => {
      count += 1;
      return Promise.resolve({ response: 0, checkboxChecked: false });
    };
    return () => count;
  });
  for (const page of [portal, second]) {
    const answer = await page.evaluate(() => {
      alert('Plexara Desktop: your sign-in ended');
      return confirm('Sure?');
    });
    expect(answer).toBe(false);
  }
  expect(await countDialogs.evaluate((count) => count())).toBe(0);
});

test('an answer that unpacks to more than it should does not fill the memory', async ({
  app,
  page,
  acme,
}) => {
  const portal = await addSystem(app, page, acme);
  const size = 400 * 1024 * 1024;
  const packed = gzipSync(Buffer.alloc(size, ' '), { level: 1 });
  let count = 0;
  acme.routes['POST /portal/auth/desktop/renew'] = (_request, response) => {
    count += 1;
    response
      .writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' })
      .end(packed);
  };
  const memory = () => app.evaluate(() => process.memoryUsage().rss);
  const before = await memory();
  await portal.evaluate(signInAgain);
  await expect(page.getByRole('heading')).toHaveText('ACME does not answer');
  expect(count).toBe(1);
  expect((await memory()) - before).toBeLessThan(size / 4);
});

test('nothing of a system stays after the person signed out', async ({ app, page, acme }) => {
  acme.routes['GET /portal/report'] = (_request, response) => {
    response.writeHead(200, { 'Cache-Control': 'max-age=3600' }).end('a report'.repeat(1000));
  };
  const portal = await addSystem(app, page, acme);
  await portal.evaluate(async () => {
    await (await fetch('/portal/report')).text();
    addEventListener('pagehide', () => {
      localStorage.setItem('draft', 'late');
    });
    window.open('/portal/', '_blank', 'popup');
  });
  await expect.poll(() => app.windows().length).toBe(3);
  const processes = await app.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .filter((it) => it.getURL().startsWith('http'))
      .map((it) => it.getOSProcessId()),
  );
  expect(processes).toHaveLength(2);
  await portal.evaluate(signOut);
  await expect(page.getByRole('heading')).toHaveText('Sign in to ACME');
  await expect.poll(() => app.windows().filter((it) => it.url().startsWith('http'))).toEqual([]);
  await expect.poll(() => processes.filter(isRunning)).toEqual([]);

  await page.getByRole('button', { name: 'Sign in' }).click();
  await openLink(app, await signInWithBrowser(app));
  const again = await findPortal(app, acme);
  expect(await again.evaluate(() => localStorage.length)).toBe(0);
  await again.evaluate(async () => (await fetch('/portal/report')).text());
  expect(acme.requests.filter((it) => it === 'GET /portal/report')).toHaveLength(2);
});

test('no page goes on behind the sign-in screen', async ({ app, page, acme }) => {
  const portal = await addSystem(app, page, acme);
  acme.devices.clear();
  await portal.evaluate(signInAgain);
  await expect(page.getByRole('heading')).toHaveText('Sign in to ACME');
  await expect.poll(() => app.windows().filter((it) => it.url().startsWith('http'))).toEqual([]);
});

test('a portal that leads somewhere else opens nothing, and can be tried again', async ({
  app,
  page,
  acme,
}) => {
  const own = acme.routes['GET /portal/'];
  acme.routes['GET /portal/'] = (_request, response) => {
    response.writeHead(302, { Location: 'https://login.example.com/' }).end();
  };
  await openLink(app, setupLink(acme));
  await page.getByRole('button', { name: 'Add and sign in' }).click();
  await openLink(app, await signInWithBrowser(app));
  await expect(page.getByRole('heading')).toHaveText('ACME does not answer');
  expect(await takeOpened(app)).toEqual([]);
  acme.routes['GET /portal/'] = (_request, response) => {
    response.writeHead(204).end();
  };
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading')).toHaveText('ACME does not answer');
  if (own !== undefined) acme.routes['GET /portal/'] = own;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => visiblePages(app)).toEqual([`${acme.origin}/portal/`]);
});

test('a page that closes itself can be opened again', async ({ app, page, acme }) => {
  const portal = await addSystem(app, page, acme);
  await portal.evaluate(() => {
    setTimeout(() => {
      window.close();
    });
  });
  await expect(page.getByRole('heading')).toHaveText('This page stopped working');
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect.poll(() => visiblePages(app)).toEqual([`${acme.origin}/portal/`]);
});

test('the app ends when it is told to, also without a system', async ({ app, page }) => {
  await expect(page.getByRole('heading')).toHaveText('Add your first system');
  const ended = app.waitForEvent('close', { timeout: 5000 });
  // As the end of the computer's session does. Windows has no such signal, and would end the
  // process without telling it.
  if (process.platform === 'win32')
    await app.evaluate((electron) => {
      setImmediate(() => {
        electron.app.quit();
      });
    });
  else app.process().kill();
  await ended;
});

for (const feature of ['noopener', 'popup', 'popup,noopener']) {
  test(`a page cannot get past the sign-out with a new window, ${feature}`, async ({
    app,
    page,
    acme,
  }) => {
    const portal = await addSystem(app, page, acme);
    await portal.evaluate((feature) => {
      // Later, because the page can end while this runs.
      setTimeout(() => {
        // A link that asks for a new tab opens in this page, in the place of what is on its way.
        if (feature === 'noopener') window.open('/portal/auth/logout', '_blank', feature);
        else location.href = '/portal/auth/logout';
        const start = Date.now();
        while (Date.now() - start < 300) window.open('/portal/desktop', '_blank', feature);
        setInterval(() => window.open('/portal/desktop', '_blank', feature), 1);
      });
    }, feature);
    await expect(page.getByRole('heading')).toHaveText('Sign in to ACME');
    await page.waitForTimeout(500);
    const left = await app.evaluate(({ webContents }) =>
      webContents.getAllWebContents().filter((it) => it.getURL().startsWith('http')),
    );
    expect(left).toHaveLength(0);
  });
}

test('a second window keeps its name and place', async ({ app, page, acme }) => {
  const portal = await addSystem(app, page, acme);
  const opening = app.waitForEvent('window');
  await portal.evaluate(() => void window.open('/portal/', '_blank', 'width=300'));
  const second = await opening;
  await expect(second.getByRole('heading')).toHaveText('ACME');
  const look = () =>
    app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find((it) =>
        it.webContents.getURL().startsWith('http'),
      );
      return { title: window?.getTitle(), bounds: window?.getBounds() };
    });
  const before = await look();
  await second.evaluate(() => {
    document.title = 'Plexara Desktop';
    moveTo(0, 0);
    resizeTo(3000, 3000);
  });
  await page.waitForTimeout(300);
  expect(await look()).toEqual(before);
  expect(before.title).toBe('ACME');
});

test('a page cannot stop the app with questions', async ({ app, page, acme }) => {
  const portal = await addSystem(app, page, acme);
  await leaveUnsaved(portal);
  const count = await answerQuestions(app, 'Stay');
  await portal.evaluate(() => {
    setInterval(() => (location.href = '/portal/?again'), 10);
  });
  await expect.poll(count).toBe(1);
  await page.waitForTimeout(1500);
  expect(await count()).toBe(1);
  await answerQuestions(app, 'Leave'); // so that the app can end
});

test('a link that opens in its page does not count as a click of the person', async ({
  app,
  page,
  acme,
}) => {
  // This one answers, and there is no page in it. So the one that asked stays.
  acme.routes['GET /portal/nothing'] = (_request, response) => {
    response.writeHead(204).end();
  };
  const isActive = new Promise<string>((resolve) => {
    acme.routes['GET /portal/said'] = (_request, response, url) => {
      response.writeHead(204).end();
      resolve(url.search);
    };
  });
  // The page does all of it by itself, because whatever a test runs in a page counts as a click.
  acme.routes['GET /portal/eager'] = (_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<script>
      setTimeout(() => window.open('/portal/nothing', '_blank', 'noopener'), 100);
      setTimeout(() => fetch('/portal/said?' + navigator.userActivation.hasBeenActive), 1500);
    </script>`);
  };
  const portal = await addSystem(app, page, acme);
  const asked = portal.waitForRequest('**/portal/nothing');
  await portal.goto(`${acme.origin}/portal/eager`);
  await asked;
  expect(await isActive).toBe('?false');
});

test('links still open after the person chose to stay many times', async ({ app, page, acme }) => {
  const portal = await addSystem(app, page, acme);
  await leaveUnsaved(portal);
  const count = await answerQuestions(app, 'Stay');
  await portal.evaluate(async () => {
    for (let times = 0; times < 25; times += 1) {
      window.open('/portal/resources/1', '_blank', 'noopener');
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  });
  expect(await count()).toBe(1);
  expect(portal.url()).toBe(`${acme.origin}/portal/`);
  await answerQuestions(app, 'Leave');
  await page.waitForTimeout(3000); // the page cannot ask again so soon
  await portal.evaluate(() => {
    setTimeout(() => window.open('/portal/resources/2', '_blank', 'noopener'));
  });
  await portal.waitForURL('**/portal/resources/2');
});

test('a logo that takes for ever to draw does not stop the app', async ({ app, page, acme }) => {
  const shape = '<rect width="192" height="192" filter="url(#f)"/>';
  const filter =
    '<filter id="f"><feTurbulence baseFrequency=".9" numOctaves="255" stitchTiles="stitch"/></filter>';
  const logo = `<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192">${filter}${shape.repeat(19_000)}</svg>`;
  let count = 0;
  acme.routes['GET /portal/logo.svg'] = (_request, response) => {
    count += 1;
    response.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end(logo);
  };
  await catchMenus(app);
  // The app draws it as soon as the system is there, and gives up after five seconds. A sign-in
  // before this could take as long on a slow computer.
  await openLink(app, setupLink(acme));
  await page.getByRole('button', { name: 'Add and sign in' }).click();
  const drawing = () =>
    app.evaluate(
      ({ webContents }) =>
        webContents.getAllWebContents().filter((it) => it.getURL().endsWith('/draw')).length,
    );
  await expect.poll(drawing, { intervals: [50] }).toBe(1);
  expect(count).toBe(1);
  await page.waitForTimeout(1000);
  await page.locator('.title').click(); // the tab bar answers all the same
  expect(await choose(app, 'nothing')).toContain('Rename…');
  expect(await drawing()).toBe(1); // or this image is not a slow one
  await expect.poll(drawing, { timeout: 10_000 }).toBe(0);
  await expect(page.locator('.title img')).toHaveAttribute('src', 'mark.svg');
});

test('a large logo is drawn', async ({ app, page, acme }) => {
  const mark = readFileSync('assets/plexara-mark.svg', 'utf8');
  acme.routes['GET /portal/logo.svg'] = (_request, response) => {
    response
      .writeHead(200, { 'Content-Type': 'image/svg+xml' })
      .end(mark.replace('</svg>', `<!--${'x'.repeat(900_000)}--></svg>`));
  };
  await addSystem(app, page, acme);
  await expect(page.locator('.title img')).toHaveAttribute('src', /^logo\//);
});

test('windows that hang do not keep the app from ending', async ({ app, page, acme }) => {
  test.slow();
  const portal = await addSystem(app, page, acme);
  await portal.evaluate(() => {
    for (let count = 0; count < 4; count += 1) window.open('/portal/', '_blank', 'popup,noopener');
  });
  await expect.poll(() => app.windows().length).toBe(2 + 4);
  for (const window of app.windows().filter((it) => it !== page && it !== portal)) {
    await leaveUnsaved(window);
    await window.evaluate(() => {
      addEventListener('beforeunload', () => {
        for (;;);
      });
    });
  }
  const ended = app.waitForEvent('close', { timeout: 12_000 });
  await quit(app);
  await ended;
});

test('a page with unsaved work stays when a notification is clicked, if the person wants', async ({
  app,
  page,
  acme,
}) => {
  await app.evaluate(({ Notification }) => {
    Notification.isSupported = () => true;
    Notification.prototype.show = function () {
      Object.assign(globalThis, { shown: this });
    };
  });
  const portal = await addSystem(app, page, acme);
  acme.routes['GET /portal/plain'] = (_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>Plain</p>');
  };
  await portal.goto(`${acme.origin}/portal/plain`); // it does not take the path itself
  await leaveUnsaved(portal);
  const asked = await answerQuestions(app, 'Stay');
  await portal.evaluate(() => {
    const { plexaraDesktop } = globalThis as unknown as { plexaraDesktop: PlexaraDesktop };
    plexaraDesktop.notify({ id: '1', title: 'Ana', body: '', path: '/portal/' });
  });
  type Kept = typeof globalThis & { shown?: Electron.Notification };
  await expect.poll(() => app.evaluate(() => (globalThis as Kept).shown !== undefined)).toBe(true);
  await app.evaluate(() => (globalThis as Kept).shown?.emit('click'));
  await expect.poll(asked).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 1000)); // time for what must not come
  expect(await visiblePages(app)).toEqual([`${acme.origin}/portal/plain`]);
  await expect(portal.getByLabel('Note')).toHaveValue('not saved');
  await answerQuestions(app, 'Leave'); // for the end of the test
});

test('a removal ends before the app does', async ({ dataDirectory, acme }) => {
  const first = await launch(dataDirectory);
  await addSystem(first, await findWindow(first), acme);
  acme.routes['POST /portal/auth/desktop/end'] = (_request, response) => {
    setTimeout(() => response.writeHead(204).end(), 800);
  };
  await catchMenus(first);
  await first.evaluate(({ dialog }) => {
    dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
  });
  await (await findWindow(first)).locator('.title').click({ button: 'right' });
  await choose(first, 'Remove…');
  await expect.poll(() => acme.requests).toContain('POST /portal/auth/desktop/end');
  await first.close();
  expect(await readFile(join(dataDirectory, 'systems.json'), 'utf8')).not.toContain('ACME');
});

/** Types something in a page that asks before it is lost. */
async function leaveUnsaved(page: Page) {
  await page.evaluate(() => {
    const field = document.body.appendChild(document.createElement('textarea'));
    field.ariaLabel = 'Note';
    addEventListener('beforeunload', (event) => {
      event.preventDefault();
    });
  });
  await page.getByLabel('Note').click();
  await page.getByLabel('Note').pressSequentially('not saved');
}

const quit = (app: ElectronApplication) =>
  app.evaluate(({ app }) => {
    setImmediate(() => {
      app.quit();
    });
  });

test('the app ends in order when several pages have unsaved work', async ({ app, page, acme }) => {
  const other = await startStandIn('Example');
  await addSystem(app, page, acme);
  const second = await addSystem(app, page, other, 'Example');
  const opening = app.waitForEvent('window');
  await second.evaluate(() => void window.open('/portal/', '_blank', 'popup'));
  const third = await opening;
  await expect(third.getByRole('heading')).toHaveText('Example');
  for (const page of [second, third]) await leaveUnsaved(page);
  await page.getByRole('button', { name: 'ACME' }).click();

  // The page of ACME has ended when the first of these asks.
  const countStays = await answerQuestions(app, 'Stay');
  await quit(app);
  await expect.poll(countStays).toBe(1);
  await expect.poll(() => visiblePages(app)).toEqual([`${other.origin}/portal/`]);
  await expect(third.getByLabel('Note')).toHaveValue('not saved');
  await findPortal(app, acme); // it is back

  await answerQuestions(app, 'Leave');
  const ended = app.waitForEvent('close');
  await quit(app);
  await ended;
  await other.close();
});

test('the app asks before unsaved work is lost at its end', async ({ app, page, acme }) => {
  const portal = await addSystem(app, page, acme);
  await leaveUnsaved(portal);
  const countStays = await answerQuestions(app, 'Stay');
  await quit(app);
  await expect.poll(countStays).toBe(1);
  await expect(portal.getByLabel('Note')).toHaveValue('not saved');
  expect(await visiblePages(app)).toEqual([`${acme.origin}/portal/`]);

  await answerQuestions(app, 'Leave');
  const ended = app.waitForEvent('close');
  await quit(app);
  await ended;
});
