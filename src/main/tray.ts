import { app, Menu, nativeImage, Tray } from 'electron';

import { describeAppItems } from './menus.ts';
import type { OwnItems } from './menus.ts';

/** The icon beside the clock, for the time when the window is closed. */
export class TrayIcon {
  /** The icon goes away when nothing refers to it. */
  readonly #tray: Tray;
  readonly #open: () => void;
  readonly #ownItems: OwnItems;
  #tip: string | undefined;

  constructor(iconPath: string, open: () => void, ownItems: OwnItems) {
    this.#tray = new Tray(readIcon(iconPath));
    this.#open = open;
    this.#ownItems = ownItems;
    this.#tray.on('click', open); // some desktops on Linux open the menu instead
    this.showCount(0);
    this.refresh();
  }

  /** A desktop on Linux takes a changed menu only as a new one. */
  refresh(): void {
    this.#tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: `Open ${app.name}`, click: this.#open },
        { type: 'separator' },
        ...describeAppItems(this.#ownItems),
      ]),
    );
  }

  showCount(count: number): void {
    const tip = count === 0 ? app.name : `${app.name}, ${String(count)} unread`;
    if (tip === this.#tip) return; // setting it takes it away from under the mouse
    this.#tip = tip;
    this.#tray.setToolTip(tip);
  }
}

/** The icon of the app in the sizes of a taskbar, for screens with more pixels to a point too. */
function readIcon(path: string): Electron.NativeImage {
  const whole = nativeImage.createFromPath(path);
  const icon = nativeImage.createEmpty();
  for (const scaleFactor of [1, 1.5, 2]) {
    const side = 16 * scaleFactor;
    const buffer = whole.resize({ width: side, height: side, quality: 'best' }).toPNG();
    icon.addRepresentation({ scaleFactor, width: side, height: side, buffer });
  }
  return icon;
}
