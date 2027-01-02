import { readFile, writeFile } from 'node:fs/promises';

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { Logo } from '../../src/main/branding.ts';
import { WholeFile } from '../../src/main/file.ts';
import { setAppMenu } from '../../src/main/menus.ts';
import { Shell } from '../../src/main/shell.ts';
import { Systems } from '../../src/main/systems.ts';
import { Vault } from '../../src/main/vault.ts';
import { portalChannels } from '../../src/shared/portal.ts';
import type { Action, ShellState } from '../../src/shared/shell.ts';
import { startStandIn } from '../stand-in/server.ts';
import type { StandIn } from '../stand-in/server.ts';
import * as electron from './electron.ts';
import { temporaryPath } from './temporary.ts';

vi.mock('electron', () => import('./electron.ts'));

let acme: StandIn;
let path: string;

beforeEach(async () => {
  electron.resetElectron();
  path = await temporaryPath('');
  acme = await startStandIn();
  onTestFinished(() => acme.close());
});

const { app, BrowserWindow, choose, dialog, ipcMain, menus, net, WebContentsView } = electron;

const drawLogo = vi.fn((logo: Logo): Promise<Logo | undefined> => Promise.resolve(logo));
const showCount = vi.fn();
const ownItems = () => [];

// A window shows the count every five seconds, and would do so in the tests after its own.
beforeEach(() => {
  const timers = vi.spyOn(globalThis, 'setInterval');
  return () => {
    for (const { value } of timers.mock.results) clearInterval(value as NodeJS.Timeout);
    timers.mockRestore();
  };
});

async function start(names: string[] = []) {
  const systems = await Systems.load(`${path}systems.json`, true);
  for (const name of names) await systems.add(`https://${name.toLowerCase()}.example.com`, name);
  const vault = await Vault.load(`${path}sign-ins.json`, undefined);
  const placeFile = new WholeFile(`${path}window.json`);
  const shell = new Shell({ systems, vault, placeFile, drawLogo, showCount, ownItems });
  await shell.show();
  const { webContents } = theWindow();
  ipcMain.emit('shell:ready', { sender: webContents, senderFrame: webContents.mainFrame });
  return { shell, systems, vault };
}

const theWindow = () => {
  const window = BrowserWindow.all.at(-1);
  if (window === undefined) throw new Error('there is no window');
  return window;
};
const state = () => theWindow().webContents.send.mock.lastCall?.[1] as ShellState;
const names = () => state().tabs.map((tab) => tab.name);
const view = (place: number) => {
  const found = WebContentsView.all[place];
  if (found === undefined) throw new Error('there is no such view');
  return found;
};

async function act(action: Action | { do: string }) {
  const { webContents } = theWindow();
  ipcMain.emit('shell:act', { sender: webContents, senderFrame: webContents.mainFrame }, action);
  await new Promise(setImmediate);
}

const link = (name = 'ACME', origin = acme.origin) =>
  `plexara://connect?v=1&url=${encodeURIComponent(origin)}&name=${name}`;

/** Does the browser's part of the sign-in that was opened last. */
async function useBrowser(): Promise<string> {
  await vi.waitFor(() => {
    expect(electron.shell.openExternal).toHaveBeenCalled();
  });
  const [address = ''] = electron.shell.openExternal.mock.lastCall ?? [];
  const page = await (await fetch(address)).text();
  const answer = await fetch(`${acme.origin}/portal/auth/desktop/confirm`, {
    method: 'POST',
    body: new URLSearchParams({ start: /value="([\w-]+)"/.exec(page)?.[1] ?? '' }),
    redirect: 'manual',
  });
  return answer.headers.get('location') ?? '';
}

async function addAcme(shell: Shell) {
  await shell.openLink(link());
  await act({ do: 'add', name: 'ACME' });
  await shell.openLink(await useBrowser());
  await vi.waitFor(() => {
    expect(state().screen.kind).toBe('open');
  });
}

describe('Shell', () => {
  it('makes one window, with a sandbox and the page of the app', async () => {
    const { shell } = await start();
    await Promise.all([shell.show(), shell.show()]);
    expect(BrowserWindow.all).toHaveLength(1);
    expect(theWindow().options).toMatchObject({
      width: 1200,
      height: 800,
      minWidth: 640,
      minHeight: 420,
      titleBarStyle: 'hidden',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    expect(theWindow().options['webPreferences']).toHaveProperty(
      'preload',
      expect.stringMatching(/preload\.cjs$/),
    );
    expect(theWindow().loadURL).toHaveBeenCalledExactlyOnceWith('plexara-desktop://app/index.html');
    expect(theWindow().options['trafficLightPosition']).toEqual({ x: 18, y: 9 });
    expect(theWindow().maximize).not.toHaveBeenCalled();
    expect(theWindow().webContents.send.mock.lastCall?.[0]).toBe('shell:state');
    expect(theWindow().focus).toHaveBeenCalledTimes(2);
    expect(theWindow().restore).not.toHaveBeenCalled();
    theWindow().minimized = true;
    await shell.show();
    expect(theWindow().restore).toHaveBeenCalledOnce();
  });

  it('makes one window when it is asked twice at once', async () => {
    const { shell } = await start();
    theWindow().close();
    await Promise.all([shell.show(), shell.show()]);
    expect(BrowserWindow.all).toHaveLength(2);
  });

  it('makes a whole window also while the pages end', async () => {
    const { shell } = await start(['One', 'Two']);
    theWindow().close();
    const [first, second] = [view(0), view(1)];
    let answer = () => undefined as unknown;
    second.webContents.close.mockImplementationOnce(() => {
      answer = () => second.webContents.emit('will-prevent-unload', { preventDefault: vi.fn() });
    });
    const leaving = shell.leave();
    await vi.waitFor(() => {
      expect(second.webContents.close).toHaveBeenCalled(); // it asks, and the first has ended
    });
    await shell.show();
    expect(theWindow().loadURL).toHaveBeenCalledOnce();
    expect([...theWindow().children]).toEqual([second]);
    answer(); // the person stays
    expect(await leaving).toBe(false);
    expect(first.webContents.isDestroyed()).toBe(true);
    expect(theWindow().children.size).toBe(2);
    theWindow().close();
    const count = BrowserWindow.all.length;
    await shell.show();
    expect(BrowserWindow.all).toHaveLength(count + 1);
  });

  it('keeps the place of the window, and the pages when it is closed', async () => {
    const bounds = { x: 50, y: 60, width: 900, height: 600 };
    await writeFile(`${path}window.json`, JSON.stringify({ bounds, isMaximized: true }));
    const { shell } = await start(['One']);
    const first = theWindow();
    expect(first.options).toMatchObject(bounds);
    expect(first.maximize).toHaveBeenCalledOnce();
    expect(first.children.size).toBe(1);
    first.close();
    expect(first.children.size).toBe(0);
    await vi.waitFor(async () => {
      expect(JSON.parse(await readFile(`${path}window.json`, 'utf8'))).toEqual({
        bounds: first.size,
        isMaximized: false,
      });
    });
    await shell.show();
    expect(theWindow()).not.toBe(first);
    expect([...theWindow().children]).toEqual([view(0)]);
    expect(view(0).bounds).toEqual({ x: 0, y: 32, width: 1000, height: 668 });
    expect(view(0).webContents.close).not.toHaveBeenCalled();
  });

  it('shows the logo that a system names, and another when the colors change', async () => {
    const { shell, systems } = await start(['One']);
    await addAcme(shell);
    const id = systems.all[1]?.id ?? '';
    const logo = () => state().tabs[1]?.logo ?? '';
    const at = (address: string) => new URL(address, 'plexara-desktop://app/index.html').href;
    await vi.waitFor(() => {
      expect(logo()).toMatch(/^logo\/[\da-f-]{36}$/);
    });
    expect(state().tabs[0]?.logo).toBe('mark.svg');
    const first = logo();
    expect(shell.answer(at(first))?.headers.get('Content-Type')).toBe('image/svg+xml');
    expect(shell.answer(at('mark.svg'))).toBeUndefined();
    electron.nativeTheme.emit('updated');
    await vi.waitFor(() => {
      expect(logo()).not.toBe(first);
    });
    expect(shell.answer(at(first))).toBeUndefined();
    const last = logo();
    // One that cannot be drawn, and one that is late, change nothing.
    drawLogo.mockResolvedValueOnce(undefined);
    electron.nativeTheme.emit('updated');
    await vi.waitFor(() => {
      expect(drawLogo).toHaveBeenCalledTimes(3);
    });
    drawLogo.mockImplementationOnce((logo) => {
      electron.nativeTheme.shouldUseDarkColors = true;
      return Promise.resolve(logo);
    });
    electron.nativeTheme.emit('updated');
    await vi.waitFor(() => {
      expect(drawLogo).toHaveBeenCalledTimes(4);
    });
    await new Promise(setImmediate);
    expect(logo()).toBe(last);
    dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
    await act({ do: 'tab-menu', id });
    choose(menus.shown, 'Remove…');
    await vi.waitFor(() => {
      expect(names()).toEqual(['One']);
    });
    expect(shell.answer(at(last))).toBeUndefined();
  });

  it('waits for renewals and writes before the app ends', async () => {
    const { shell, vault, systems } = await start();
    await addAcme(shell);
    const id = systems.all[0]?.id ?? '';
    const before = vault.get(id);
    shell.wake();
    void systems.rename(id, 'Last');
    theWindow().close();
    await shell.settle();
    expect(vault.get(id)).not.toBe(before);
    expect([...acme.devices][0]?.credential).toBe(vault.get(id));
    expect(await readFile(`${path}systems.json`, 'utf8')).toContain('"Last"');
    expect(await readFile(`${path}window.json`, 'utf8')).toContain('"width":1000');
  });

  it('waits for a removal before the app ends', async () => {
    const { shell, systems } = await start(['One']);
    await addAcme(shell);
    const id = systems.all[1]?.id ?? '';
    const stored = electron.sessions.get(`persist:system-${id}`);
    let clear: () => void = () => undefined;
    stored?.clearData.mockReturnValueOnce(new Promise((resolve) => (clear = resolve)));
    dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
    await act({ do: 'tab-menu', id });
    choose(menus.shown, 'Remove…');
    await vi.waitFor(() => {
      expect(stored?.clearData).toHaveBeenCalledOnce();
    });
    theWindow().close(); // it goes on without the window
    const settling = shell.settle();
    clear();
    await settling;
    expect(systems.all.map((system) => system.name)).toEqual(['One']);
    expect(await readFile(`${path}systems.json`, 'utf8')).not.toContain('ACME');
  });

  it.each([
    ['linux', [], 1],
    ['win32', [], 1],
    ['darwin', [], 0], // it is in the Dock there
    ['linux', ['One'], 0],
  ])('on %s with the systems %j, ends %i times with its window', async (platform, names, count) => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
    await start(names);
    theWindow().close();
    expect(app.listenerCount('window-all-closed')).toBe(1); // Electron ends the app without one
    app.emit('window-all-closed');
    vi.unstubAllGlobals();
    expect(app.quit).toHaveBeenCalledTimes(count);
  });

  it.each([
    ['closed', 1],
    ['open', 0],
  ])('with the window %s, ends %i times after the last system is removed', async (place, count) => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }));
    const { shell, systems } = await start(['One']);
    const id = systems.all[0]?.id ?? '';
    const stored = electron.sessions.get(`persist:system-${id}`);
    let clear: () => void = () => undefined;
    stored?.clearData.mockReturnValueOnce(new Promise((resolve) => (clear = resolve)));
    dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
    await act({ do: 'tab-menu', id });
    choose(menus.shown, 'Remove…');
    await vi.waitFor(() => {
      expect(stored?.clearData).toHaveBeenCalledOnce();
    });
    if (place === 'closed') theWindow().close();
    app.emit('window-all-closed');
    expect(app.quit).not.toHaveBeenCalled(); // the removal is not over
    clear();
    await shell.settle();
    vi.unstubAllGlobals();
    expect(app.quit).toHaveBeenCalledTimes(count);
  });

  it('follows the colors of the computer', async () => {
    electron.nativeTheme.shouldUseDarkColors = true;
    await start();
    expect(theWindow().options).toMatchObject({
      backgroundColor: '#15181d',
      titleBarOverlay: { color: '#0f1216', symbolColor: '#e4e8ed', height: 31 },
    });
    electron.nativeTheme.shouldUseDarkColors = false;
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }));
    electron.nativeTheme.emit('updated');
    vi.unstubAllGlobals();
    const light = { color: '#e4e8ed', symbolColor: '#1a1f26', height: 31 };
    expect(theWindow().setTitleBarOverlay).toHaveBeenCalledExactlyOnceWith(light);
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
    electron.nativeTheme.emit('updated');
    vi.unstubAllGlobals();
    expect(theWindow().setTitleBarOverlay).toHaveBeenCalledOnce();
    await start();
    expect(theWindow().options).toMatchObject({
      backgroundColor: '#f3f5f7',
      titleBarOverlay: light,
    });
  });

  it('listens to its own page only', async () => {
    await start(['One', 'Two']);
    const { webContents } = theWindow();
    const { send, mainFrame } = webContents;
    const [, two] = state().tabs;
    const select = { do: 'select', id: two?.id };
    send.mockClear();
    const other = new electron.FakeContents();
    const page = view(0).webContents;
    for (const event of [
      { sender: other, senderFrame: other.mainFrame },
      { sender: page, senderFrame: page.mainFrame },
      { sender: webContents, senderFrame: { url: mainFrame.url } }, // a frame in the page
      { sender: webContents, senderFrame: null },
    ]) {
      ipcMain.emit('shell:act', event, select);
      ipcMain.emit('shell:ready', event);
    }
    mainFrame.url = 'https://example.com/';
    await act(select);
    mainFrame.url = 'plexara-desktop://app/index.html';
    await act({ do: 'quit' });
    expect(send).not.toHaveBeenCalled();
    ipcMain.emit('shell:ready', { sender: webContents, senderFrame: mainFrame });
    expect(send).toHaveBeenCalledOnce();
    expect(state().tabs[0]?.isActive).toBe(true);
    await act(select);
    expect(state().tabs[1]?.isActive).toBe(true);
  });

  it('adds a system after the person agreed, and signs in', async () => {
    const { shell, systems } = await start();
    await shell.openLink(link());
    expect(state().screen).toMatchObject({ kind: 'confirm', name: 'ACME', isChecking: false });
    expect(acme.requests).toEqual([]);
    await act({ do: 'add', name: 'Our data' });
    await act({ do: 'add', name: 'Twice' });
    expect(state().screen).toMatchObject({ kind: 'confirm', isChecking: true });
    const answer = await useBrowser();
    expect(state().screen.kind).toBe('waiting');
    expect(systems.all).toMatchObject([{ origin: acme.origin, name: 'Our data' }]);
    await shell.openLink(answer);
    await vi.waitFor(() => {
      expect(state().screen.kind).toBe('open');
    });
    expect(view(0).isVisible).toBe(true);
    expect(view(0).webContents.url).toBe(`${acme.origin}/portal/`);
    expect([...electron.sessions.keys()]).toEqual([`persist:system-${systems.all[0]?.id ?? ''}`]);
    expect([...acme.devices][0]?.name).not.toBe('');
    expect(BrowserWindow.all).toHaveLength(1);
  });

  it('adds nothing when the person cancels, also while it checks', async () => {
    const { shell, systems } = await start();
    await shell.openLink(link());
    await act({ do: 'cancel' });
    expect(state().screen.kind).toBe('first-start');
    await act({ do: 'add', name: 'ACME' });
    await shell.openLink(link());
    await act({ do: 'add', name: 'ACME' });
    await act({ do: 'cancel' });
    await vi.waitFor(() => {
      expect(net.fetch).toHaveBeenCalledOnce();
    });
    await net.fetch.mock.results[0]?.value;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(systems.all).toEqual([]);
    expect(state().screen.kind).toBe('first-start');
    expect(electron.shell.openExternal).not.toHaveBeenCalled();
  });

  it('says what is wrong with an address, tries again and gives way to the next link', async () => {
    const { shell, systems } = await start();
    const { branding } = acme;
    acme.branding = {};
    await shell.openLink(link());
    await act({ do: 'add', name: 'Mine' });
    await vi.waitFor(() => {
      expect(state().screen).toMatchObject({ kind: 'problem', problem: 'add-not-plexara' });
    });
    await act({ do: 'retry' });
    expect(state().screen.kind).toBe('confirm');
    await vi.waitFor(() => {
      expect(state().screen).toMatchObject({ problem: 'add-not-plexara', name: 'Mine' });
    });
    await shell.openLink(link('Next', 'https://next.example.com'));
    expect(state().screen).toMatchObject({ kind: 'confirm', host: 'next.example.com' });
    await act({ do: 'cancel' });
    acme.branding = branding;
    expect(systems.all).toEqual([]);
  });

  it('asks about one system at a time', async () => {
    const { shell } = await start();
    await shell.openLink(link('First', 'https://first.example.com'));
    await shell.openLink(link('Second', 'https://second.example.com'));
    expect(state().screen).toMatchObject({ host: 'first.example.com' });
  });

  it('shows a system that is there when its link is opened again, and changes nothing', async () => {
    const { shell, systems } = await start(['One', 'Two']);
    const before = systems.all;
    theWindow().focus.mockClear();
    await shell.openLink(link('Other', 'https://two.example.com'));
    expect(state().tabs[1]?.isActive).toBe(true);
    expect(theWindow().focus).toHaveBeenCalled();
    expect(systems.all).toEqual(before);
    expect(state().screen.kind).toBe('signed-out');
  });

  it('ignores links it cannot read, and sign-ins it did not begin', async () => {
    const { shell } = await start(['One', 'Two']);
    theWindow().webContents.send.mockClear();
    theWindow().focus.mockClear();
    const auth = (host: string) =>
      `plexara://auth?v=1&url=https%3A%2F%2F${host}.example.com&state=a&code=b`;
    for (const text of ['plexara://quit', auth('two'), auth('other')]) await shell.openLink(text);
    app.isPackaged = true; // where a loopback address is not one to add
    await shell.openLink(link());
    expect(theWindow().webContents.send).not.toHaveBeenCalled();
    expect(theWindow().focus).not.toHaveBeenCalled();
    expect(BrowserWindow.all).toHaveLength(1);
  });

  it('signs in from its screens', async () => {
    await start(['One']);
    expect(state().screen.kind).toBe('signed-out');
    await act({ do: 'sign-in' });
    expect(state().screen.kind).toBe('waiting');
    expect(electron.shell.openExternal.mock.lastCall?.[0]).toMatch(
      /^https:\/\/one\.example\.com\/portal\/auth\/desktop\?state=/,
    );
    await act({ do: 'cancel' });
    expect(state().screen.kind).toBe('signed-out');
    await act({ do: 'sign-in' });
    await act({ do: 'retry' });
    expect(state().screen.kind).toBe('signed-out');
  });

  it('tries again from the screen of a problem', async () => {
    const { shell } = await start(['One']);
    await addAcme(shell);
    view(1).webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(state().screen).toMatchObject({ kind: 'problem', problem: 'crashed' });
    await act({ do: 'retry' });
    await vi.waitFor(() => {
      expect(state().screen.kind).toBe('open');
    });
  });

  it('shows the tab whose sign-in ended', async () => {
    const { shell } = await start(['One']);
    await shell.openLink(link());
    await act({ do: 'add', name: 'ACME' });
    const answer = await useBrowser();
    shell.selectPlace(0);
    await shell.openLink(answer);
    expect(state().tabs.map((tab) => tab.isActive)).toEqual([false, true]);
  });

  it('adds a system whose address the person typed', async () => {
    const { shell, systems } = await start();
    expect(state().screen).toEqual({ kind: 'first-start', address: '', isWrong: false });
    await act({ do: 'find', address: 'our data' });
    expect(state().screen).toEqual({ kind: 'first-start', address: 'our data', isWrong: true });
    await act({ do: 'find', address: `${acme.origin}/portal/inbox` });
    const { host } = new URL(acme.origin);
    const screen = { kind: 'confirm', host, name: host, isChecking: false, isTyped: true };
    expect(state().screen).toEqual(screen);
    expect(acme.requests).toEqual([]); // nothing is asked before the person agrees
    await act({ do: 'find', address: 'https://other.example.com' }); // not what is on the screen
    expect(state().screen).toEqual(screen);
    await act({ do: 'add', name: 'ACME' });
    await vi.waitFor(() => {
      expect(state().screen.kind).toBe('waiting');
    });
    await shell.openLink(await useBrowser());
    await vi.waitFor(() => {
      expect(state().screen.kind).toBe('open');
    });
    expect(systems.all.map((system) => system.origin)).toEqual([acme.origin]);
  });

  it('asks for an address from the menu, and goes back', async () => {
    const { shell, systems } = await start(['One', 'Two']);
    setAppMenu(shell, ownItems);
    const before = state().screen;
    choose(menus.app, 'Add a System…');
    await vi.waitFor(() => {
      expect(state().screen).toEqual({ kind: 'address', address: '', isWrong: false });
      expect(theWindow().webContents.focus).toHaveBeenCalled();
    });
    expect(view(0).isVisible).toBe(false);
    await act({ do: 'find', address: 'x y' });
    await act({ do: 'start-adding' }); // keeps what was typed
    expect(state().screen).toEqual({ kind: 'address', address: 'x y', isWrong: true });
    await act({ do: 'cancel' });
    expect(state().screen).toEqual(before);

    await act({ do: 'start-adding' });
    await act({ do: 'find', address: systems.all[1]?.origin ?? '' });
    expect(state().tabs.map((tab) => tab.isActive)).toEqual([false, true]); // it is there already
    await act({ do: 'start-adding' });
    await act({ do: 'select', id: systems.all[0]?.id ?? '' });
    expect(state().screen).toEqual(before);
    await act({ do: 'start-adding' });
    await shell.openLink(link('New', 'https://new.example.com'));
    expect(state().screen).toMatchObject({ kind: 'confirm', isTyped: false });
    await act({ do: 'cancel' });
    expect(state().screen).toEqual(before);
    await shell.openLink(link('New', 'https://new.example.com'));
    await act({ do: 'start-adding' }); // in the place of an offer
    expect(state().screen).toMatchObject({ kind: 'address' });
    await act({ do: 'cancel' });
    expect(state().screen).toEqual(before);
  });

  it('has the item in the menu of the only system, and brings the window back', async () => {
    const { shell, systems } = await start(['One']);
    await act({ do: 'tab-menu', id: systems.all[0]?.id ?? '' });
    choose(menus.shown, 'Add a System…');
    await vi.waitFor(() => {
      expect(state()).toMatchObject({ bar: 'title', screen: { kind: 'address' } });
    });
    theWindow().close();
    const count = BrowserWindow.all.length;
    await shell.startAdding();
    expect(BrowserWindow.all).toHaveLength(count + 1);
    theWindow().close();
    await shell.settle(); // the app ends
    await shell.startAdding();
    expect(BrowserWindow.all).toHaveLength(count + 1);
  });

  it('ends a rename when the person adds a system, and gives the keyboard back', async () => {
    const { shell } = await start();
    await addAcme(shell);
    await act({ do: 'tab-menu', id: state().tabs[0]?.id ?? '' });
    choose(menus.shown, 'Rename…');
    expect(state().tabs[0]?.isRenaming).toBe(true);
    await shell.startAdding();
    expect(state().tabs[0]?.isRenaming).toBe(false);
    const { focus } = view(0).webContents;
    focus.mockClear();
    await act({ do: 'cancel' });
    expect(focus).toHaveBeenCalledOnce();
  });

  it('goes back in the page that is in sight, which gets the keyboard back', async () => {
    const { shell } = await start();
    await addAcme(shell);
    const { navigationHistory, focus } = view(0).webContents;
    focus.mockClear();
    await act({ do: 'back' });
    expect(navigationHistory.goBack).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledOnce();
    await act({ do: 'forward' });
    expect(navigationHistory.goForward).toHaveBeenCalledOnce();
    await shell.startAdding();
    shell.go('back');
    expect(navigationHistory.goBack).toHaveBeenCalledOnce();
  });

  it('gives the keyboard to a page that comes in sight, but not from another program', async () => {
    const { shell } = await start();
    await addAcme(shell);
    const { focus } = view(0).webContents;
    const window = theWindow();
    await shell.startAdding();
    focus.mockClear();
    window.hasFocus = false;
    await act({ do: 'cancel' });
    expect(focus).not.toHaveBeenCalled();
    window.hasFocus = true;
    window.emit('focus');
    expect(focus).toHaveBeenCalledOnce();
    await shell.openLink(link()); // it is there already
    window.emit('focus'); // from another program, where macOS gives it to the page of the app
    expect(focus).toHaveBeenCalledTimes(3);
    const id = state().tabs[0]?.id ?? '';
    await act({ do: 'select', id }); // the click gave it to the tab
    expect(focus).toHaveBeenCalledTimes(4);

    await shell.startAdding();
    await act({ do: 'tab-menu', id });
    choose(menus.shown, 'Rename…');
    await act({ do: 'cancel' });
    window.emit('focus');
    expect(focus).toHaveBeenCalledTimes(4); // a name is being typed
    await act({ do: 'rename', id, name: 'ACME' });
    await vi.waitFor(() => {
      expect(focus).toHaveBeenCalledTimes(5);
    });
    await act({ do: 'tab-menu', id });
    choose(menus.shown, 'Rename…');
    await act({ do: 'rename', id, name: 'ACME' }); // the page in sight was there all the time
    await vi.waitFor(() => {
      expect(focus).toHaveBeenCalledTimes(6);
    });
    await act({ do: 'tab-menu', id });
    choose(menus.shown, 'Rename…');
    shell.selectNext(1);
    expect(state().tabs[0]?.isRenaming).toBe(false);
    expect(focus).toHaveBeenCalledTimes(7);

    const own = window.webContents.focus;
    own.mockClear();
    await shell.openLink(link('New', 'https://new.example.com')); // has a screen of the app
    expect(own).toHaveBeenCalledOnce();
    await act({ do: 'cancel' });
    expect(focus).toHaveBeenCalledTimes(8);

    window.close();
    await shell.show(); // in a new window, whose own page has it first
    expect(focus).toHaveBeenCalledTimes(9);
  });

  it('keeps the offer it checks when the person looks at a tab', async () => {
    const { shell, systems } = await start(['One']);
    await shell.openLink(link());
    await act({ do: 'add', name: 'ACME' });
    shell.selectPlace(0);
    await shell.startAdding();
    await shell.openLink(link('Other', 'https://other.example.com'));
    await vi.waitFor(() => {
      expect(systems.all.map((system) => system.name)).toEqual(['One', 'ACME']);
    });
  });

  it('chooses tabs by name, place and order', async () => {
    const { shell } = await start(['One', 'Two', 'Three']);
    setAppMenu(shell, ownItems);
    const active = () => state().tabs.find((tab) => tab.isActive)?.name;
    await act({ do: 'select', id: state().tabs[2]?.id ?? '' });
    expect(active()).toBe('Three');
    await act({ do: 'select', id: 'none' });
    expect(active()).toBe('Three');
    choose(menus.app, 'Next');
    expect(active()).toBe('One');
    choose(menus.app, 'Previous');
    expect(active()).toBe('Three');
    choose(menus.app, 'System 2');
    expect(active()).toBe('Two');
    choose(menus.app, 'System 9');
    expect(active()).toBe('Two');
    await act({
      do: 'more',
      ids: state()
        .tabs.slice(1)
        .map((tab) => tab.id),
    });
    expect(menus.shown.map((item) => item.label)).toEqual(['Two', 'Three']);
    choose(menus.shown, 'Three');
    expect(active()).toBe('Three');
  });

  it('leaves an offer when the person chooses a tab', async () => {
    const { shell } = await start(['One']);
    await shell.openLink(link());
    await act({ do: 'select', id: state().tabs[0]?.id ?? '' });
    expect(state().screen.kind).toBe('signed-out');
  });

  it('has nothing to choose without a system', async () => {
    const { shell } = await start();
    shell.selectNext(1);
    await shell.reload();
    shell.wake();
    expect(shell.activeContents).toBeUndefined();
    await act({ do: 'sign-in' });
    await act({ do: 'retry' });
    await act({ do: 'cancel' });
    await act({ do: 'tab-menu', id: 'none' });
    expect(state().screen.kind).toBe('first-start');
  });

  it('renames and moves a tab from its menu', async () => {
    const { systems } = await start(['One', 'Two']);
    const [one, two] = state().tabs;
    if (one === undefined || two === undefined) throw new Error('two tabs are missing');
    await act({ do: 'tab-menu', id: one.id });
    expect(() => {
      choose(menus.shown, 'Move Left');
    }).toThrow();
    expect(() => {
      choose(menus.shown, 'Sign Out');
    }).toThrow();
    theWindow().webContents.focus.mockClear();
    choose(menus.shown, 'Rename…');
    expect(theWindow().webContents.focus).toHaveBeenCalledOnce();
    expect(state().tabs.map((tab) => tab.isRenaming)).toEqual([true, false]);
    await act({ do: 'rename', id: one.id, name: ' First ' });
    await vi.waitFor(() => {
      expect(state().tabs[0]).toMatchObject({ name: 'First', isRenaming: false });
    });
    choose(menus.shown, 'Move Right');
    await vi.waitFor(() => {
      expect(names()).toEqual(['Two', 'First']);
    });
    await act({ do: 'tab-menu', id: one.id });
    expect(() => {
      choose(menus.shown, 'Move Right');
    }).toThrow();
    choose(menus.shown, 'Move Left');
    await vi.waitFor(() => {
      expect(names()).toEqual(['First', 'Two']);
    });
    await act({ do: 'move', id: one.id, place: 1 });
    await vi.waitFor(() => {
      expect(names()).toEqual(['Two', 'First']);
    });
    expect((await Systems.load(`${path}systems.json`, true)).all).toEqual(systems.all);
  });

  it('lays the page out below the tabs, or over them when it fills the screen', async () => {
    const { shell } = await start();
    await addAcme(shell);
    expect(view(0).bounds).toEqual({ x: 0, y: 32, width: 1000, height: 668 });
    theWindow().size = { x: 0, y: 0, width: 500, height: 40 };
    theWindow().emit('resize');
    expect(view(0).bounds).toEqual({ x: 0, y: 32, width: 500, height: 8 });
    view(0).webContents.emit('enter-html-full-screen');
    expect(view(0).bounds).toEqual({ x: 0, y: 0, width: 500, height: 40 });
    theWindow().close(); // and the page is told nothing
    await shell.show();
    expect(view(0).bounds).toMatchObject({ y: 32 });
  });

  it.each(['darwin', 'win32'])('has tabs only with two systems, on %s', async (platform) => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const { shell, systems } = await start(['One']);
    const { setTitleBarOverlay, setWindowButtonPosition } = theWindow();
    expect(state().bar).toBe('title');
    expect(view(0).bounds).toMatchObject({ y: 32, height: 668 });
    await act({ do: 'tab-menu', id: systems.all[0]?.id ?? '' });
    expect(menus.shown.map((item) => item.label)).not.toContain('Move Left');
    await shell.openLink(link('New', 'https://new.example.com'));
    expect(state().bar).toBe('tabs');
    expect(view(0).bounds).toMatchObject({ y: 48, height: 652 });
    if (platform === 'darwin') {
      expect(setWindowButtonPosition).toHaveBeenCalledExactlyOnceWith({ x: 18, y: 17 });
      expect(setTitleBarOverlay).not.toHaveBeenCalled();
    } else {
      expect(setTitleBarOverlay).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ height: 47 }),
      );
      expect(setWindowButtonPosition).not.toHaveBeenCalled();
    }
    await act({ do: 'cancel' });
    expect(state().bar).toBe('title');
    expect(view(0).bounds).toMatchObject({ y: 32, height: 668 });
  });

  it('takes no link of a sign-in that the person cancelled', async () => {
    const { shell } = await start();
    await shell.openLink(link());
    await act({ do: 'add', name: 'ACME' });
    const back = await useBrowser();
    await act({ do: 'cancel' });
    expect(state().screen.kind).toBe('signed-out');
    await shell.openLink(back);
    expect(state().screen.kind).toBe('signed-out');
    expect(acme.devices.size).toBe(0);
  });

  it('has the bar of its tabs from the start', async () => {
    await start(['One', 'Two']);
    theWindow().close();
    await start();
    expect(theWindow().options).toMatchObject({
      trafficLightPosition: { x: 18, y: 17 },
      titleBarOverlay: { height: 47 },
    });
    expect(view(0).bounds).toMatchObject({ y: 48 });
  });

  it('shows the page of the active system only, and gives it the keyboard', async () => {
    const { shell } = await start(['One']);
    await addAcme(shell);
    setAppMenu(shell, ownItems);
    expect([view(0).isVisible, view(1).isVisible]).toEqual([false, true]);
    const { webContents } = view(1);
    expect(shell.activeContents).toBe(webContents);
    choose(menus.app, 'Zoom In');
    choose(menus.app, 'Zoom In');
    choose(menus.app, 'Zoom Out');
    expect(webContents.zoomLevel).toBe(0.5);
    choose(menus.app, 'Actual Size');
    expect(webContents.zoomLevel).toBe(0);
    choose(menus.app, 'Reload');
    expect(webContents.reload).toHaveBeenCalledOnce();
    shell.selectPlace(0);
    expect([view(0).isVisible, view(1).isVisible]).toEqual([false, false]);
    choose(menus.app, 'Zoom In'); // there is no page to change
    expect(webContents.zoomLevel).toBe(0);
    webContents.focus.mockClear();
    shell.selectPlace(1);
    expect(webContents.focus).toHaveBeenCalledOnce();
    await shell.openLink(link('New', 'https://new.example.com'));
    expect(view(1).isVisible).toBe(false);
    shell.selectPlace(1);
    await act({ do: 'tab-menu', id: state().tabs[1]?.id ?? '' });
    choose(menus.shown, 'Reload');
    expect(webContents.reload).toHaveBeenCalledTimes(2);
  });

  it('renews every system when the computer wakes up', async () => {
    const { shell } = await start();
    await addAcme(shell);
    const count = () => acme.requests.filter((request) => request.endsWith('/renew')).length;
    const before = count();
    shell.wake();
    await vi.waitFor(() => {
      expect(count()).toBe(before + 1);
    });
  });

  it('signs out from the menu of the tab', async () => {
    const { shell, vault, systems } = await start();
    await addAcme(shell);
    const id = systems.all[0]?.id ?? '';
    expect(vault.get(id)).toBeDefined();
    await act({ do: 'tab-menu', id });
    choose(menus.shown, 'Sign Out');
    await vi.waitFor(() => {
      expect(state().screen.kind).toBe('signed-out');
    });
    expect(vault.get(id)).toBeUndefined();
    expect(acme.requests).toContain('POST /portal/auth/desktop/end');
  });

  it('gives the pages of a portal their part of the app, and no others', async () => {
    const { systems } = await start(['One', 'Two']);
    for (const { id, origin } of systems.all) {
      const { registerPreloadScript } = electron.session.fromPartition(`persist:system-${id}`);
      expect(registerPreloadScript).toHaveBeenCalledExactlyOnceWith({
        type: 'frame',
        filePath: expect.stringMatching(/portal-preload\.cjs$/) as string,
        matches: [`${origin}/portal/*`],
      });
    }
    for (const page of WebContentsView.all) {
      expect(page.options.webPreferences).not.toHaveProperty('preload'); // it would be everywhere
    }
  });

  describe('counts and notifications', () => {
    const alert = { id: '1', title: 'Ana', body: 'Hello', path: '/portal/inbox' };
    const unread = () => state().tabs.map((tab) => tab.unread);
    const counts = () => showCount.mock.calls.map(([count]: number[]) => count);

    /** Two systems with a sign-in, and what the page of each can say. */
    async function startTwo() {
      const made = await start();
      await addAcme(made.shell);
      const other = await startStandIn('Other');
      onTestFinished(() => other.close());
      const first = acme;
      acme = other;
      electron.shell.openExternal.mockClear();
      await made.shell.openLink(link('Other', other.origin));
      await act({ do: 'add', name: 'Other' });
      await made.shell.openLink(await useBrowser());
      await vi.waitFor(() => {
        expect(state().screen).toMatchObject({ kind: 'open', tab: { name: 'Other' } });
      });
      acme = first;
      showCount.mockClear();
      return { ...made, pages: [view(0).webContents, view(1).webContents] as const };
    }

    it('shows the count of each system on its tab, and their sum on the icon', async () => {
      const { pages, shell } = await startTwo();
      pages[0].say(portalChannels.unread, 2);
      pages[1].say(portalChannels.unread, 3);
      expect(unread()).toEqual([2, 3]);
      expect(showCount.mock.calls).toEqual([
        [2, theWindow()],
        [5, theWindow()],
      ]);
      shell.selectPlace(0); // draws, and changes no count
      expect(showCount).toHaveBeenCalledTimes(2);
      pages[1].say(portalChannels.unread, 0);
      expect(counts()).toEqual([2, 5, 2]);
    });

    it('sets the number on the icon again, because a page can change it', async () => {
      const every = vi.spyOn(globalThis, 'setInterval');
      const { pages } = await startTwo();
      const [again, wait] = every.mock.calls.find(([, time]) => time === 5000) ?? [];
      expect(wait).toBe(5000);
      pages[0].say(portalChannels.unread, 2);
      showCount.mockClear();
      again?.();
      expect(showCount.mock.calls).toEqual([[2, theWindow()]]);
      theWindow().close();
      again?.();
      expect(showCount).toHaveBeenLastCalledWith(2, undefined); // and not the one that is gone
    });

    it('goes on to count without a window, and shows it on the next one', async () => {
      const { pages, shell } = await startTwo();
      theWindow().close();
      pages[0].say(portalChannels.unread, 2);
      expect(showCount).toHaveBeenLastCalledWith(2, undefined);
      showCount.mockClear();
      await shell.show();
      pages[0].say(portalChannels.unread, 2); // the same, so nothing is drawn
      const { webContents } = theWindow();
      ipcMain.emit('shell:ready', { sender: webContents, senderFrame: webContents.mainFrame });
      expect(showCount.mock.calls).toEqual([[2, theWindow()]]);
      expect(unread()).toEqual([2, 0]);
    });

    it('names the system as its tab does, also after a new name', async () => {
      const { pages, systems } = await startTwo();
      const [system] = systems.all;
      await act({ do: 'rename', id: system?.id ?? '', name: 'Our data' });
      pages[0].say(portalChannels.alert, alert);
      pages[1].say(portalChannels.alert, alert); // the same id is another one at another system
      expect(electron.Notification.all.map((it) => it.options)).toMatchObject([
        { title: 'Our data', groupId: system?.id },
        { title: 'Other', groupId: systems.all[1]?.id },
      ]);
    });

    it.each(['closed', 'minimized', 'behind'])(
      'opens what a notification is about with the window %s',
      async (place) => {
        const { pages, shell } = await startTwo();
        pages[0].say(portalChannels.listen);
        pages[0].say(portalChannels.alert, alert);
        if (place === 'closed') theWindow().close();
        else theWindow().minimized = place === 'minimized';
        const windows = BrowserWindow.all.length;
        theWindow().focus.mockClear();
        electron.Notification.all[0]?.emit('click');
        await vi.waitFor(() => {
          expect(pages[0].send).toHaveBeenCalledExactlyOnceWith(
            portalChannels.open,
            '/portal/inbox',
          );
        });
        expect(pages[1].send).not.toHaveBeenCalled();
        expect(shell.activeContents).toBe(pages[0]);
        expect(BrowserWindow.all).toHaveLength(place === 'closed' ? windows + 1 : windows);
        if (place !== 'closed') expect(theWindow().focus).toHaveBeenCalledOnce();
        expect(theWindow().restore).toHaveBeenCalledTimes(place === 'minimized' ? 1 : 0);
      },
    );

    it('shows the tab whose page asks about unsaved work', async () => {
      const { pages, shell } = await startTwo();
      expect(shell.activeContents).toBe(pages[1]);
      pages[0].emit('will-prevent-unload', { preventDefault: vi.fn() });
      expect(shell.activeContents).toBe(pages[0]);
    });

    it.each([
      ['Stay', 1, false],
      ['Leave', 0, true],
    ])('asks about unsaved work before that, for %s', async (_answer, answer, isLeft) => {
      const { pages, shell } = await startTwo();
      const [page] = pages;
      const event = { preventDefault: vi.fn() };
      page.loadURL.mockImplementationOnce((url) => {
        page.emit('will-prevent-unload', event);
        if (event.preventDefault.mock.calls.length > 0) page.emit('did-navigate', {}, url, 200);
        page.emit('did-stop-loading');
        return Promise.resolve();
      });
      dialog.showMessageBoxSync.mockReturnValueOnce(answer);
      page.say(portalChannels.alert, alert); // the page does not take the path itself
      page.loadURL.mockClear();
      electron.Notification.all[0]?.emit('click');
      await vi.waitFor(() => {
        expect(page.loadURL).toHaveBeenCalledOnce();
      });
      expect(event.preventDefault).toHaveBeenCalledTimes(isLeft ? 1 : 0);
      expect(state().screen.kind).toBe('open'); // and does not say that the system is away
      expect(shell.activeContents).toBe(page);
    });

    it.each(['Sign Out', 'Remove…'])('clears what a system left after %s', async (item) => {
      const { pages, systems } = await startTwo();
      pages[0].say(portalChannels.unread, 2);
      pages[1].say(portalChannels.unread, 3);
      pages[0].say(portalChannels.alert, alert);
      pages[1].say(portalChannels.alert, alert);
      if (item === 'Remove…') dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
      await act({ do: 'tab-menu', id: systems.all[0]?.id ?? '' });
      choose(menus.shown, item);
      await vi.waitFor(() => {
        expect(counts()).toEqual([2, 5, 3]);
      });
      const closed = electron.Notification.all.map((it) => it.close.mock.calls.length);
      expect(closed).toEqual([1, 0]);
    });
  });

  it('removes a system and what was stored for it, after a question', async () => {
    const { shell, vault, systems } = await start(['One']);
    await addAcme(shell);
    const id = systems.all[1]?.id ?? '';
    await act({ do: 'tab-menu', id });
    choose(menus.shown, 'Remove…');
    await vi.waitFor(() => {
      expect(dialog.showMessageBox).toHaveBeenCalledOnce();
    });
    expect(dialog.showMessageBox.mock.lastCall?.[1]).toMatchObject({
      type: 'warning',
      buttons: ['Remove', 'Cancel'],
      message: 'Remove ACME?',
      detail: expect.stringContaining(new URL(acme.origin).host) as string,
      defaultId: 1,
      cancelId: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(systems.all).toHaveLength(2);

    dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
    choose(menus.shown, 'Remove…');
    const stored = electron.sessions.get(`persist:system-${id}`);
    await vi.waitFor(() => {
      expect(names()).toEqual(['One']);
    });
    expect(stored?.clearData).toHaveBeenCalledOnce();
    expect(state().tabs[0]?.isActive).toBe(true);
    expect(vault.get(id)).toBeUndefined();
    expect(view(1).webContents.close).toHaveBeenCalledOnce();
    expect([...theWindow().children]).toEqual([view(0)]);
    expect(await readFile(`${path}systems.json`, 'utf8')).not.toContain(id);
  });

  it('goes on to the tab beside one that was removed, and stays on another', async () => {
    const { shell } = await start(['One', 'Two', 'Three']);
    const remove = async (place: number, left: string[]) => {
      await act({ do: 'tab-menu', id: state().tabs[place]?.id ?? '' });
      dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
      choose(menus.shown, 'Remove…');
      await vi.waitFor(() => {
        expect(names()).toEqual(left);
      });
      return state().tabs.find((tab) => tab.isActive)?.name;
    };
    shell.selectPlace(1);
    expect(await remove(0, ['Two', 'Three'])).toBe('Two');
    expect(await remove(0, ['Three'])).toBe('Three');
    expect(await remove(0, [])).toBeUndefined();
    expect(state().screen.kind).toBe('first-start');
  });

  it('does not ask about a system without a window', async () => {
    await start(['One']);
    await act({ do: 'tab-menu', id: state().tabs[0]?.id ?? '' });
    theWindow().close();
    choose(menus.shown, 'Remove…');
    choose(menus.shown, 'Rename…');
    electron.nativeTheme.emit('updated');
    const { webContents } = theWindow();
    ipcMain.emit('shell:ready', { sender: webContents, senderFrame: webContents.mainFrame });
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });
});
