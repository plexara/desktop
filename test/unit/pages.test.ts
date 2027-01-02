import { EventEmitter } from 'node:events';

import type { App, MenuItemConstructorOptions, WindowOpenHandlerResponse } from 'electron';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { confineEverything } from '../../src/main/confine.ts';
import { WholeFile } from '../../src/main/file.ts';
import {
  describeLoginItem,
  setAppMenu,
  showEditMenu,
  showMoreMenu,
  showTabMenu,
} from '../../src/main/menus.ts';
import { Shell } from '../../src/main/shell.ts';
import { Systems } from '../../src/main/systems.ts';
import { Vault } from '../../src/main/vault.ts';
import type { ShellState } from '../../src/shared/shell.ts';
import * as electron from './electron.ts';
import { temporaryPath } from './temporary.ts';

vi.mock('electron', () => import('./electron.ts'));

const { BrowserWindow, choose, clipboard, dialog, FakeContents, menus } = electron;
type Contents = InstanceType<typeof FakeContents>;

beforeEach(() => {
  vi.useRealTimers();
  electron.resetElectron();
});

/** The page of a system, and the rules that Electron would ask about it. */
async function openPage() {
  const app = new EventEmitter();
  confineEverything(app as App);
  const path = await temporaryPath('');
  const systems = await Systems.load(`${path}systems.json`, true);
  await systems.add('https://data.example.com', 'ACME');
  const vault = await Vault.load(`${path}sign-ins.json`, undefined);
  const shell = new Shell({
    systems,
    vault,
    placeFile: new WholeFile(`${path}window.json`),
    drawLogo: () => Promise.resolve(undefined),
    showCount: () => undefined,
    ownItems: () => [],
  });
  await shell.show();
  const session = electron.sessions.get(`persist:system-${systems.all[0]?.id ?? ''}`);
  if (session === undefined) throw new Error('there is no session');
  // Not the first ones there are: a test before this one can have made them a moment late.
  const view = electron.WebContentsView.all.find(
    ({ options }) => options.webPreferences['session'] === session,
  );
  if (view === undefined) throw new Error('there is no view');
  const contents = view.webContents;
  const window = BrowserWindow.all.find(({ children }) => children.has(view));
  if (window === undefined) throw new Error('there is no window');
  const confined = new Set<Contents>();
  const open = (page: Contents, url: string) => {
    if (!confined.has(page)) app.emit('web-contents-created', {}, page);
    confined.add(page);
    const handler = page.setWindowOpenHandler.mock.lastCall?.[0] as (details: {
      url: string;
    }) => WindowOpenHandlerResponse;
    return handler({ url });
  };
  return { app, shell, systems, contents, open, session, window };
}

describe('the page of a system', () => {
  it('opens its own pages in a window, and others outside', async () => {
    const { contents, open } = await openPage();
    const answer = open(contents, 'https://data.example.com/portal/a');
    expect(answer).toMatchObject({ action: 'allow', outlivesOpener: true });
    const count = BrowserWindow.all.length;
    const made = new FakeContents();
    // A page chooses these in the third argument of `window.open`.
    const chosen = { frame: false, alwaysOnTop: true, closable: false, webPreferences: {} };
    const options = { ...chosen, webContents: made };
    const second = answer.createWindow?.(options) as unknown as Contents;
    const window = BrowserWindow.all.at(-1);
    expect(second).toBe(window?.webContents);
    expect(second).toBe(made);
    expect(window?.options).toEqual({
      webContents: made,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        disableDialogs: true,
        focusOnNavigation: false,
      },
      width: 1100,
      height: 760,
      title: 'ACME',
    });

    expect(open(second, 'https://example.com/')).toEqual({ action: 'deny' });
    expect(electron.shell.openExternal).toHaveBeenCalledExactlyOnceWith('https://example.com/');
    const next = open(second, 'https://data.example.com/portal/b');
    expect(next).toMatchObject({ action: 'allow', outlivesOpener: true });
    next.createWindow?.({});
    expect(BrowserWindow.all).toHaveLength(count + 2);
    second.emit('context-menu', {}, { ...parameters, linkURL: 'https://example.com/' });
    expect(menus.shown).toHaveLength(1);
    const event = {
      preventDefault: vi.fn(),
      url: 'https://data.example.com/portal/auth/login',
      isMainFrame: true,
    };
    second.emit('will-frame-navigate', event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it('may save files, because its session is that of a system', async () => {
    const { app, session } = await openPage();
    app.emit('session-created', session);
    const event = { preventDefault: vi.fn() };
    session.emit('will-download', event);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('has the menu to copy and paste, as the page of the app has', async () => {
    const { contents, window } = await openPage();
    for (const page of [contents, window.webContents]) {
      menus.shown = [];
      page.emit('context-menu', {}, { ...parameters, selectionText: 'a' });
      expect(menus.shown).toHaveLength(1);
    }
  });

  it('asks before work that is not saved is lost', async () => {
    const { contents } = await openPage();
    const event = { preventDefault: vi.fn() };
    dialog.showMessageBoxSync.mockReturnValueOnce(0);
    contents.emit('will-prevent-unload', event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    contents.emit('will-prevent-unload', event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(dialog.showMessageBoxSync).toHaveBeenLastCalledWith({
      type: 'question',
      message: 'Leave this page of ACME?',
      detail: 'What you did not save is lost.',
      buttons: ['Leave', 'Stay'],
      defaultId: 1,
      cancelId: 1,
    });
  });
});

const parameters = {
  editFlags: { canCut: true, canCopy: true, canPaste: false },
  isEditable: false,
  linkURL: '',
  selectionText: '',
  dictionarySuggestions: [] as string[],
};

describe('a page that asks without end', () => {
  const ask = (contents: Contents, isLeft = false) => {
    const event = { preventDefault: vi.fn() };
    contents.emit('will-prevent-unload', event);
    expect(event.preventDefault).toHaveBeenCalledTimes(isLeft ? 1 : 0);
    return dialog.showMessageBoxSync.mock.calls.length;
  };

  it('is quiet for a moment after the person chose to stay', async () => {
    const { contents, shell, window } = await openPage();
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(ask(contents)).toBe(1);
    vi.advanceTimersByTime(2999);
    expect(ask(contents)).toBe(1);
    vi.advanceTimersByTime(1);
    expect(ask(contents)).toBe(2);
    // What the person does is not what the page does.
    await shell.reload();
    expect(ask(contents)).toBe(3);
    shell.go('back');
    expect(ask(contents)).toBe(4);
    shell.selectPlace(0);
    const { webContents } = window;
    const id = (webContents.send.mock.lastCall?.[1] as ShellState).tabs[0]?.id;
    electron.ipcMain.emit(
      'shell:act',
      { sender: webContents, senderFrame: webContents.mainFrame },
      { do: 'tab-menu', id },
    );
    choose(menus.shown, 'Reload');
    expect(ask(contents)).toBe(5);
    dialog.showMessageBoxSync.mockReturnValueOnce(0);
    vi.advanceTimersByTime(3000);
    expect(ask(contents, true)).toBe(6);
    expect(ask(contents)).toBe(7); // after Leave it may ask again
    contents.isUnsaved = true;
    expect(await shell.leave()).toBe(false);
    expect(dialog.showMessageBoxSync).toHaveBeenCalledTimes(8);
  });
});

describe('the end of the app', () => {
  it('ends every page, or opens them again when the person stays at one', async () => {
    const { shell, contents, systems, window } = await openPage();
    const other = await systems.add('https://other.example.com', 'Other');
    expect(systems.all).toHaveLength(2);
    expect(other.name).toBe('Other');
    contents.isUnsaved = true;
    shell.selectPlace(1);
    const count = BrowserWindow.all.length;
    window.close();
    expect(await shell.leave()).toBe(false);
    expect(dialog.showMessageBoxSync).toHaveBeenCalledOnce();
    expect(BrowserWindow.all).toHaveLength(count + 1);
    expect(contents.isDestroyed()).toBe(false);
    dialog.showMessageBoxSync.mockReturnValueOnce(0);
    expect(await shell.leave()).toBe(true);
    expect(contents.isDestroyed()).toBe(true);
  });

  it('asks nothing for a window that opens after the page of its tab ended', async () => {
    const { shell, contents, open } = await openPage();
    contents.emit('did-navigate', {}, 'https://data.example.com/portal/', 200);
    const answer = open(contents, 'https://data.example.com/portal/a');
    expect(await shell.leave()).toBe(true);
    const late = answer.createWindow?.({}) as unknown as Contents;
    late.isUnsaved = true;
    expect(shell.activeContents).toBeUndefined();
    await vi.waitFor(() => {
      expect(late.isDestroyed()).toBe(true);
    });
    expect(dialog.showMessageBoxSync).not.toHaveBeenCalled();
  });
});

describe('a second window', () => {
  it('has the name of its system and an ordinary place, whatever the page wants', async () => {
    const { contents, open, systems } = await openPage();
    open(contents, 'https://data.example.com/portal/a').createWindow?.({});
    const second = BrowserWindow.all.at(-1);
    await systems.rename(systems.all[0]?.id ?? '', 'Our data');
    const event = { preventDefault: vi.fn() };
    second?.emit('page-title-updated', event, 'Plexara Desktop');
    second?.webContents.emit('content-bounds-updated', event, { x: 0, y: 0 });
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    expect(second?.setTitle).toHaveBeenCalledExactlyOnceWith('Our data');
  });

  it('is what Back, Reload and the zoom are about while it is in front', async () => {
    const { contents, open, shell, window } = await openPage();
    open(contents, 'https://data.example.com/portal/a').createWindow?.({});
    const second = BrowserWindow.all.at(-1);
    BrowserWindow.focused = second ?? null;
    setAppMenu(shell, () => []);
    choose(menus.app, 'Zoom In');
    choose(menus.app, 'Reload');
    choose(menus.app, 'Back');
    choose(menus.app, 'Forward');
    expect(second?.webContents.navigationHistory.goBack).toHaveBeenCalledOnce();
    expect(second?.webContents.navigationHistory.goForward).toHaveBeenCalledOnce();
    expect(second?.webContents.zoomLevel).toBe(0.5);
    expect(second?.webContents.reload).toHaveBeenCalledOnce();
    BrowserWindow.focused = window;
    choose(menus.app, 'Reload');
    expect(shell.activeContents).toBeUndefined();
    expect(second?.webContents.reload).toHaveBeenCalledOnce();
  });
});

describe('setAppMenu', () => {
  const outline = (items: MenuItemConstructorOptions[]): unknown[] =>
    items.map((item) =>
      Array.isArray(item.submenu)
        ? [item.label, outline(item.submenu)]
        : (item.role ?? item.type ?? `${item.label ?? ''} ${String(item.accelerator)}`),
    );
  const build = (platform: string, onLoginItem = () => undefined) => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    setAppMenu(
      {
        activeContents: undefined,
        go: () => undefined,
        reload: () => Promise.resolve(),
        selectNext: () => undefined,
        selectPlace: () => undefined,
        startAdding: () => Promise.resolve(),
      },
      () => [describeLoginItem(onLoginItem)],
    );
    return outline(menus.app);
  };

  it('has what a menu of its system has', () => {
    const common = (back: string, forward: string) => [
      'fileMenu',
      'editMenu',
      [
        'View',
        [
          `Back ${back}`,
          `Forward ${forward}`,
          'Reload CmdOrCtrl+R',
          'separator',
          'Actual Size CmdOrCtrl+0',
          'Zoom In CmdOrCtrl+Plus',
          'Zoom Out CmdOrCtrl+-',
          'separator',
          'togglefullscreen',
          'toggleDevTools',
        ],
      ],
      [
        'Systems',
        [
          'Add a System… CmdOrCtrl+N',
          'separator',
          'Next Ctrl+Tab',
          'Previous Ctrl+Shift+Tab',
          'separator',
          ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `System ${String(n)} CmdOrCtrl+${String(n)}`),
        ],
      ],
      'windowMenu',
    ];
    const own = [
      'about',
      'separator',
      'checkbox', // Start at Login
      'separator',
      'services',
      'separator',
      'hide',
      'hideOthers',
      'unhide',
      'separator',
      'quit',
    ];
    expect(build('darwin')).toEqual([['Plexara Desktop', own], ...common('Cmd+[', 'Cmd+]')]);
    expect(build('win32')).toEqual(common('Alt+Left', 'Alt+Right'));
  });

  it('starts the app at login when the person chooses it, and not before', () => {
    const onLoginItem = vi.fn();
    const item = () => {
      build('darwin', onLoginItem);
      return (menus.app[0]?.submenu as MenuItemConstructorOptions[])[2];
    };
    expect(item()).toMatchObject({ label: 'Start at Login', enabled: false, checked: false });
    electron.app.opensAtLogin = true; // a build that is not installed does not even ask
    expect(item()).toMatchObject({ checked: false });
    electron.app.opensAtLogin = false;
    electron.app.isPackaged = true;
    expect(item()).toMatchObject({ enabled: true, checked: false });
    expect(electron.app.setLoginItemSettings).not.toHaveBeenCalled();
    for (const isWanted of [true, false]) {
      choose(menus.app, 'Start at Login');
      expect(electron.app.setLoginItemSettings).toHaveBeenLastCalledWith({ openAtLogin: isWanted });
      expect(item()).toMatchObject({ checked: isWanted });
    }
    expect(onLoginItem).toHaveBeenCalledTimes(2);
  });

  it('has no developer tools in an installed app', () => {
    electron.app.isPackaged = true;
    expect(JSON.stringify(build('linux'))).not.toContain('toggleDevTools');
    expect(
      menus.app.flatMap((item) => (Array.isArray(item.submenu) ? item.submenu : [])),
    ).toHaveLength(9 + 14);
  });
});

describe('showTabMenu', () => {
  it('has the items of the app on Linux, where nothing else may show them', () => {
    const show = (platform: string) => {
      vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
      const nothing = () => undefined;
      showTabMenu({
        isFirst: true,
        isLast: true,
        isSignedIn: true,
        addSystem: nothing,
        rename: nothing,
        reload: nothing,
        move: nothing,
        signOut: nothing,
        remove: nothing,
        ownItems: () => [describeLoginItem(nothing)],
      });
      vi.unstubAllGlobals();
      return menus.shown.map((item) => item.label ?? item.role ?? item.type);
    };
    electron.app.appData = '/nowhere';
    const add = ['Add a System…', 'separator'];
    const common = [...add, 'Rename…', 'Reload', 'separator', 'Sign Out', 'Remove…'];
    for (const platform of ['darwin', 'win32']) expect(show(platform)).toEqual(common);
    const own = ['separator', 'Start at Login', 'separator', 'quit'];
    expect(show('linux')).toEqual([...common, ...own]);
  });
});

describe('showMoreMenu', () => {
  it('says how much is unread, and shows a name as it is', () => {
    const tab = { logo: '', isActive: false, isRenaming: false };
    const select = vi.fn();
    showMoreMenu(
      [
        { ...tab, id: 'a', name: 'Q&A', unread: 0 },
        { ...tab, id: 'b', name: 'R&&D', unread: 100 },
        { ...tab, id: 'c', name: 'C', unread: 99 },
      ],
      select,
    );
    expect(menus.shown.map((item) => item.label)).toEqual(['Q&&A', 'R&&&&D (99+)', 'C (99)']);
    choose(menus.shown, 'Q&&A');
    expect(select).toHaveBeenCalledExactlyOnceWith('a');
  });
});

describe('showEditMenu', () => {
  const show = (changes: Partial<typeof parameters>) => {
    const contents = new FakeContents();
    menus.shown = [];
    showEditMenu(contents as never, { ...parameters, ...changes } as never);
    return { contents, items: menus.shown };
  };

  it('has nothing for a page without a selection', () => {
    expect(show({}).items).toEqual([]);
  });

  it('copies a selection and the address of a link', () => {
    expect(show({ selectionText: 'a' }).items).toEqual([{ role: 'copy', enabled: true }]);
    const { items } = show({ linkURL: 'https://example.com/' });
    expect(items).toHaveLength(1);
    choose(items, 'Copy Link');
    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith('https://example.com/');
  });

  it('edits a field, and corrects a word', () => {
    expect(show({ isEditable: true }).items).toEqual([
      { role: 'cut', enabled: true },
      { role: 'copy', enabled: true },
      { role: 'paste', enabled: false },
    ]);
    const { contents, items } = show({ isEditable: true, dictionarySuggestions: ['data'] });
    expect(items.map((item) => item.label ?? item.type ?? item.role)).toEqual([
      'data',
      'separator',
      'cut',
      'copy',
      'paste',
    ]);
    choose(items, 'data');
    expect(contents.replaceMisspelling).toHaveBeenCalledExactlyOnceWith('data');
  });
});
