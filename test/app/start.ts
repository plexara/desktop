import { fileURLToPath } from 'node:url';

import { _electron, expect, test as base } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';

import { testArguments, withDataDirectory } from '../launch.ts';
import { startStandIn } from '../stand-in/server.ts';
import type { StandIn } from '../stand-in/server.ts';

const early = fileURLToPath(import.meta.resolve('./early.ts'));

/** The errors that no code of the app caught, in the test that runs. */
const uncaught: string[] = [];

export async function launch(dataDirectory: string, ...extra: string[]) {
  const app = await _electron.launch({
    args: ['-r', early, '.', ...testArguments(dataDirectory), ...extra],
    chromiumSandbox: true,
  });
  // An error that nobody catches would show a box and wait. Here it fails the test.
  await app.evaluate(() => {
    process.on('uncaughtException', (error) => {
      process.stderr.write(`UNCAUGHT ${error.stack ?? String(error)}\n`);
    });
    process.on('unhandledRejection', (reason) => {
      process.stderr.write(
        `UNCAUGHT ${reason instanceof Error ? (reason.stack ?? '') : String(reason)}\n`,
      );
    });
  });
  app.process().stderr?.on('data', (data: Buffer) => {
    if (data.includes('UNCAUGHT')) uncaught.push(data.toString());
  });
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    Object.assign(globalThis, { opened });
    shell.openExternal = (address) => {
      opened.push(address);
      return Promise.resolve();
    };
  });
  return app;
}

interface Fixtures {
  noErrors: undefined;
  dataDirectory: string;
  app: ElectronApplication;
  page: Page;
  acme: StandIn;
}

export const test = base.extend<Fixtures>({
  noErrors: [
    // eslint-disable-next-line no-empty-pattern -- Playwright requires a destructured argument
    async ({}, use) => {
      uncaught.length = 0;
      await use(undefined);
      expect(uncaught).toEqual([]);
    },
    { auto: true },
  ],
  // eslint-disable-next-line no-empty-pattern -- Playwright requires a destructured argument
  dataDirectory: async ({}, use) => {
    await withDataDirectory(use);
  },
  app: async ({ dataDirectory }, use) => {
    const app = await launch(dataDirectory);
    await use(app);
    await app.close();
  },
  page: async ({ app }, use) => {
    await use(await findWindow(app));
  },
  // eslint-disable-next-line no-empty-pattern -- Playwright requires a destructured argument
  acme: async ({}, use) => {
    const acme = await startStandIn('ACME');
    await use(acme);
    await acme.close();
  },
});

/** Passes a link to the app in the way of a second start, which is the same on every system. */
export async function openLink(app: ElectronApplication, link: string): Promise<void> {
  await app.evaluate(({ app }, argument) => {
    app.emit('second-instance', {}, ['app', argument], '', null);
  }, link);
}

export const setupLink = (system: StandIn, name = 'ACME') =>
  `plexara://connect?v=1&url=${encodeURIComponent(system.origin)}&name=${encodeURIComponent(name)}`;

/** The addresses that went to the browser since the last call. */
export function takeOpened(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened.splice(0));
}

/** Does what the person does in the browser, and gives the link that it ends with. */
export async function signInWithBrowser(app: ElectronApplication): Promise<string> {
  let address: string | undefined;
  // The app asks the system first, which takes a while on a slow network or among many systems.
  await expect
    .poll(async () => (address ??= (await takeOpened(app))[0]), { timeout: 15_000 })
    .toBeDefined();
  const page = await (await fetch(address ?? '')).text();
  const answer = await fetch(new URL('/portal/auth/desktop/confirm', address), {
    method: 'POST',
    body: new URLSearchParams({ start: /name="start" value="([\w-]+)"/.exec(page)?.[1] ?? '' }),
    redirect: 'manual',
  });
  return answer.headers.get('location') ?? '';
}

export async function addSystem(
  app: ElectronApplication,
  page: Page,
  system: StandIn,
  name?: string,
) {
  await openLink(app, setupLink(system, name));
  await page.getByRole('button', { name: 'Add and sign in' }).click();
  await openLink(app, await signInWithBrowser(app));
  return findPortal(app, system);
}

/** The page of the app itself. The first one that comes can be one that draws a logo. */
export async function findWindow(app: ElectronApplication): Promise<Page> {
  let window: Page | undefined;
  await expect
    .poll(() => (window = app.windows().find((page) => page.url().endsWith('/index.html'))), {
      timeout: 15_000,
    })
    .toBeDefined()
    .catch(() => undefined);
  if (window !== undefined) return window;
  const seen = app.windows().map((page) => page.url());
  const real = await app.evaluate(({ webContents }) =>
    webContents.getAllWebContents().map((it) => [it.getURL(), it.isLoading()]),
  );
  throw new Error(`the test sees ${JSON.stringify(seen)}, the app has ${JSON.stringify(real)}`);
}

/** The page of a system, which the app shows below the tabs. The first one can take a while. */
export async function findPortal(app: ElectronApplication, system: StandIn): Promise<Page> {
  let portal: Page | undefined;
  await expect
    .poll(
      () => (portal = app.windows().find((page) => page.url() === `${system.origin}/portal/`)),
      { timeout: 15_000 },
    )
    .toBeDefined();
  if (portal === undefined) throw new Error('the system has no page');
  return portal;
}

/** Shows no menu, and keeps it for `choose`. A menu of the system is out of a test's reach. */
export async function catchMenus(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ Menu }) => {
    Menu.prototype.popup = function () {
      Object.assign(globalThis, { menu: this });
    };
  });
}

type Caught = typeof globalThis & { menu?: Electron.Menu };

/** Chooses an item of the menu that the app showed last, and gives the names of them all. */
export async function choose(app: ElectronApplication, label: string): Promise<string[]> {
  await expect.poll(() => app.evaluate(() => (globalThis as Caught).menu !== undefined)).toBe(true);
  return app.evaluate((_electron, wanted) => {
    const items = (globalThis as Caught).menu?.items ?? [];
    delete (globalThis as Caught).menu;
    items.find((item) => item.label === wanted)?.click();
    return items.map((item) => item.label);
  }, label);
}

/** Which pages are in sight below the tabs. */
export function visiblePages(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(({ BrowserWindow, WebContentsView }) =>
    BrowserWindow.getAllWindows()
      .flatMap((window) => window.contentView.children)
      .flatMap((view) =>
        view instanceof WebContentsView && view.getVisible() ? [view.webContents.getURL()] : [],
      )
      .filter((url) => url.startsWith('http')),
  );
}
