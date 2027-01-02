import { app, clipboard, Menu } from 'electron';
import type { ContextMenuParams, MenuItemConstructorOptions, WebContents } from 'electron';

import type { TabView } from '../shared/shell.ts';
import { sayCount } from '../shared/shell.ts';
import { setStartsAtLogin, startsAtLogin } from './login-item.ts';
import type { Shell } from './shell.ts';

type Tabs = Pick<
  Shell,
  'activeContents' | 'go' | 'reload' | 'selectNext' | 'selectPlace' | 'startAdding'
>;

const addItem = { label: 'Add a System…', accelerator: 'CmdOrCtrl+N' };

/** Gives what is in the menu about the app itself, as it is now. */
export type OwnItems = () => MenuItemConstructorOptions[];

export function setAppMenu(shell: Tabs, ownItems: OwnItems): void {
  const zoom = (step: number) => {
    const contents = shell.activeContents;
    if (contents !== undefined) contents.zoomLevel = step === 0 ? 0 : contents.zoomLevel + step;
  };
  const isMac = process.platform === 'darwin';
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac ? [describeMacMenu(ownItems)] : []),
      { role: 'fileMenu' },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          {
            label: 'Back',
            accelerator: isMac ? 'Cmd+[' : 'Alt+Left',
            click: () => {
              shell.go('back');
            },
          },
          {
            label: 'Forward',
            accelerator: isMac ? 'Cmd+]' : 'Alt+Right',
            click: () => {
              shell.go('forward');
            },
          },
          { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => void shell.reload() },
          { type: 'separator' },
          {
            label: 'Actual Size',
            accelerator: 'CmdOrCtrl+0',
            click: () => {
              zoom(0);
            },
          },
          {
            label: 'Zoom In',
            accelerator: 'CmdOrCtrl+Plus',
            click: () => {
              zoom(0.5);
            },
          },
          {
            label: 'Zoom Out',
            accelerator: 'CmdOrCtrl+-',
            click: () => {
              zoom(-0.5);
            },
          },
          { type: 'separator' },
          { role: 'togglefullscreen' },
          ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }]),
        ],
      },
      {
        label: 'Systems',
        submenu: [
          { ...addItem, click: () => void shell.startAdding() },
          { type: 'separator' },
          {
            label: 'Next',
            accelerator: 'Ctrl+Tab',
            click: () => {
              shell.selectNext(1);
            },
          },
          {
            label: 'Previous',
            accelerator: 'Ctrl+Shift+Tab',
            click: () => {
              shell.selectNext(-1);
            },
          },
          { type: 'separator' },
          ...Array.from({ length: 9 }, (_, place) => ({
            label: `System ${String(place + 1)}`,
            accelerator: `CmdOrCtrl+${String(place + 1)}`,
            click: () => {
              shell.selectPlace(place);
            },
          })),
        ],
      },
      { role: 'windowMenu' },
    ]),
  );
}

/** The usual menu of an app on macOS, with its own items. */
function describeMacMenu(ownItems: OwnItems): MenuItemConstructorOptions {
  return {
    label: app.name,
    submenu: [
      { role: 'about' },
      { type: 'separator' },
      ...ownItems(),
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit' },
    ],
  };
}

/** For the menus of Windows and Linux, where the window has no menu bar. */
export function describeAppItems(ownItems: OwnItems): MenuItemConstructorOptions[] {
  return [...ownItems(), { type: 'separator' }, { role: 'quit' }];
}

/**
 * A build that is not installed leaves the computer alone. `onLoginItem` is called when the person
 * changed it.
 */
export function describeLoginItem(onLoginItem: () => void): MenuItemConstructorOptions {
  return {
    label: 'Start at Login',
    type: 'checkbox',
    enabled: app.isPackaged,
    checked: app.isPackaged && startsAtLogin(),
    click: ({ checked }) => {
      setStartsAtLogin(checked);
      onLoginItem();
    },
  };
}

export interface TabMenu {
  isFirst: boolean;
  isLast: boolean;
  isSignedIn: boolean;
  addSystem: () => void;
  rename: () => void;
  reload: () => void;
  move: (step: 1 | -1) => void;
  signOut: () => void;
  remove: () => void;
  ownItems: OwnItems;
}

export function showTabMenu(tab: TabMenu): void {
  const moves: MenuItemConstructorOptions[] = [
    {
      label: 'Move Left',
      enabled: !tab.isFirst,
      click: () => {
        tab.move(-1);
      },
    },
    {
      label: 'Move Right',
      enabled: !tab.isLast,
      click: () => {
        tab.move(1);
      },
    },
  ];
  const isOnly = tab.isFirst && tab.isLast;
  Menu.buildFromTemplate([
    // With tabs there is a button for it beside them.
    ...(isOnly ? [{ ...addItem, click: tab.addSystem }, { type: 'separator' as const }] : []),
    { label: 'Rename…', click: tab.rename },
    { label: 'Reload', click: tab.reload },
    ...(isOnly ? [] : moves),
    { type: 'separator' },
    { label: 'Sign Out', enabled: tab.isSignedIn, click: tab.signOut },
    { label: 'Remove…', click: tab.remove },
    // Not every desktop there shows an icon beside the clock, which has these too.
    ...(process.platform === 'linux'
      ? [{ type: 'separator' as const }, ...describeAppItems(tab.ownItems)]
      : []),
  ]).popup();
}

/** The tabs that do not fit. */
export function showMoreMenu(tabs: readonly TabView[], select: (id: string) => void): void {
  Menu.buildFromTemplate(
    tabs.map(({ id, name, unread }) => ({
      // One `&` marks the letter after it.
      label: name.replaceAll('&', '&&') + (unread === 0 ? '' : ` (${sayCount(unread)})`),
      click: () => {
        select(id);
      },
    })),
  ).popup();
}

export function showEditMenu(contents: WebContents, parameters: ContextMenuParams): void {
  const { editFlags, isEditable, linkURL, selectionText } = parameters;
  const items: MenuItemConstructorOptions[] = parameters.dictionarySuggestions.map((word) => ({
    label: word,
    click: () => {
      contents.replaceMisspelling(word);
    },
  }));
  if (items.length > 0) items.push({ type: 'separator' });
  if (linkURL !== '') {
    items.push({
      label: 'Copy Link',
      click: () => {
        void clipboard.writeText(linkURL);
      },
    });
  }
  if (isEditable) items.push({ role: 'cut', enabled: editFlags.canCut });
  if (isEditable || selectionText !== '') items.push({ role: 'copy', enabled: editFlags.canCopy });
  if (isEditable) items.push({ role: 'paste', enabled: editFlags.canPaste });
  if (items.length > 0) Menu.buildFromTemplate(items).popup();
}
