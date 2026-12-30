import { app, clipboard, Menu } from 'electron';
import type { ContextMenuParams, MenuItemConstructorOptions, WebContents } from 'electron';

import type { Shell } from './shell.ts';
import type { System } from './systems.ts';

type Tabs = Pick<Shell, 'activeContents' | 'reload' | 'selectNext' | 'selectPlace'>;

export function setAppMenu(shell: Tabs): void {
  const zoom = (step: number) => {
    const contents = shell.activeContents;
    if (contents !== undefined) contents.zoomLevel = step === 0 ? 0 : contents.zoomLevel + step;
  };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      { role: 'fileMenu' },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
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

export interface TabMenu {
  isFirst: boolean;
  isLast: boolean;
  isSignedIn: boolean;
  rename: () => void;
  reload: () => void;
  move: (step: 1 | -1) => void;
  signOut: () => void;
  remove: () => void;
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
  Menu.buildFromTemplate([
    { label: 'Rename…', click: tab.rename },
    { label: 'Reload', click: tab.reload },
    ...(tab.isFirst && tab.isLast ? [] : moves),
    { type: 'separator' },
    { label: 'Sign Out', enabled: tab.isSignedIn, click: tab.signOut },
    { label: 'Remove…', click: tab.remove },
  ]).popup();
}

/** The systems whose tabs do not fit. */
export function showMoreMenu(systems: readonly System[], select: (id: string) => void): void {
  Menu.buildFromTemplate(
    systems.map((system) => ({
      label: system.name,
      click: () => {
        select(system.id);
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
