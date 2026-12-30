import { EventEmitter } from 'node:events';

import type { App, MenuItemConstructorOptions, WindowOpenHandlerResponse } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { confineEverything } from '../../src/main/confine.ts';
import { WholeFile } from '../../src/main/file.ts';
import { setAppMenu, showEditMenu } from '../../src/main/menus.ts';
import { Shell } from '../../src/main/shell.ts';
import { Systems } from '../../src/main/systems.ts';
import { Vault } from '../../src/main/vault.ts';
import * as electron from './electron.ts';
import { temporaryPath } from './temporary.ts';

vi.mock('electron', () => import('./electron.ts'));

const { BrowserWindow, choose, clipboard, dialog, FakeContents, menus } = electron;
type Contents = InstanceType<typeof FakeContents>;

beforeEach(electron.resetElectron);

/** The page of a system, and the rules that Electron would ask about it. */
async function openPage() {
  const app = new EventEmitter();
  confineEverything(app as App);
  const path = await temporaryPath('');
  const systems = await Systems.load(`${path}systems.json`, true);
  await systems.add('https://data.example.com', 'ACME');
  const vault = await Vault.load(`${path}sign-ins.json`, undefined);
  const shell = new Shell({ systems, vault, placeFile: new WholeFile(`${path}window.json`) });
  await shell.show();
  const contents = electron.WebContentsView.all[0]?.webContents;
  if (contents === undefined) throw new Error('there is no view');
  const confined = new Set<Contents>();
  const open = (page: Contents, url: string) => {
    if (!confined.has(page)) app.emit('web-contents-created', {}, page);
    confined.add(page);
    const handler = page.setWindowOpenHandler.mock.lastCall?.[0] as (details: {
      url: string;
    }) => WindowOpenHandlerResponse;
    return handler({ url });
  };
  const session = electron.sessions.get(`persist:system-${systems.all[0]?.id ?? ''}`);
  if (session === undefined) throw new Error('there is no session');
  return { app, contents, open, session, window: BrowserWindow.all[0] };
}

describe('the page of a system', () => {
  it('opens its own pages in a window, and others outside', async () => {
    const { contents, open } = await openPage();
    const answer = open(contents, 'https://data.example.com/portal/a');
    expect(answer).toMatchObject({ action: 'allow', outlivesOpener: true });
    const options = { webPreferences: { sandbox: true }, webContents: {} };
    const second = answer.createWindow?.(options) as unknown as Contents;
    const window = BrowserWindow.all.at(-1);
    expect(second).toBe(window?.webContents);
    expect(window?.options).toEqual({ ...options, width: 1100, height: 760, title: 'ACME' });

    expect(open(second, 'https://example.com/')).toEqual({ action: 'deny' });
    expect(electron.shell.openExternal).toHaveBeenCalledExactlyOnceWith('https://example.com/');
    const next = open(second, 'https://data.example.com/portal/b');
    expect(next).toMatchObject({ action: 'allow', outlivesOpener: true });
    next.createWindow?.(options);
    expect(BrowserWindow.all).toHaveLength(3);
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
    for (const page of [contents, window?.webContents]) {
      menus.shown = [];
      page?.emit('context-menu', {}, { ...parameters, selectionText: 'a' });
      expect(menus.shown).toHaveLength(1);
    }
  });

  it('asks before work that is not saved is lost', async () => {
    const { contents } = await openPage();
    const event = { preventDefault: vi.fn() };
    contents.emit('will-prevent-unload', event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    dialog.showMessageBoxSync.mockReturnValueOnce(0);
    contents.emit('will-prevent-unload', event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(dialog.showMessageBoxSync).toHaveBeenLastCalledWith({
      type: 'question',
      message: 'Leave this page?',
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

describe('setAppMenu', () => {
  const outline = (items: MenuItemConstructorOptions[]): unknown[] =>
    items.map((item) =>
      Array.isArray(item.submenu)
        ? [item.label, outline(item.submenu)]
        : (item.role ?? item.type ?? `${item.label ?? ''} ${String(item.accelerator)}`),
    );
  const build = (platform: string) => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
    setAppMenu({
      activeContents: undefined,
      reload: () => Promise.resolve(),
      selectNext: () => undefined,
      selectPlace: () => undefined,
    });
    vi.unstubAllGlobals();
    return outline(menus.app);
  };

  it('has what a menu of its system has', () => {
    const common = [
      'fileMenu',
      'editMenu',
      [
        'View',
        [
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
          'Next Ctrl+Tab',
          'Previous Ctrl+Shift+Tab',
          'separator',
          ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `System ${String(n)} CmdOrCtrl+${String(n)}`),
        ],
      ],
      'windowMenu',
    ];
    expect(build('darwin')).toEqual(['appMenu', ...common]);
    expect(build('win32')).toEqual(common);
  });

  it('has no developer tools in an installed app', () => {
    electron.app.isPackaged = true;
    expect(JSON.stringify(build('linux'))).not.toContain('toggleDevTools');
    expect(
      menus.app.flatMap((item) => (Array.isArray(item.submenu) ? item.submenu : [])),
    ).toHaveLength(7 + 12);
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
