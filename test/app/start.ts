import { _electron, expect, test as base } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';

import { testArguments, withDataDirectory } from '../launch.ts';
import { startStandIn } from '../stand-in/server.ts';
import type { StandIn } from '../stand-in/server.ts';

export async function launch(dataDirectory: string, ...extra: string[]) {
  const app = await _electron.launch({
    args: ['.', ...testArguments(dataDirectory), ...extra],
    chromiumSandbox: true,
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
  dataDirectory: string;
  app: ElectronApplication;
  page: Page;
  acme: StandIn;
}

export const test = base.extend<Fixtures>({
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
    await use(await app.firstWindow());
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
  await expect.poll(async () => (address ??= (await takeOpened(app))[0])).toBeDefined();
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

/** The page of a system, which the app shows below the tabs. */
export async function findPortal(app: ElectronApplication, system: StandIn): Promise<Page> {
  let portal: Page | undefined;
  await expect
    .poll(() => (portal = app.windows().find((page) => page.url() === `${system.origin}/portal/`)))
    .toBeDefined();
  if (portal === undefined) throw new Error('the system has no page');
  return portal;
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
