import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describeLoginItem } from '../../src/main/menus.ts';
import { TrayIcon } from '../../src/main/tray.ts';
import * as electron from './electron.ts';

vi.mock('electron', () => import('./electron.ts'));

beforeEach(() => {
  electron.resetElectron();
});

const { app, choose, Tray } = electron;

function createTray() {
  const open = vi.fn();
  const onLoginItem = vi.fn();
  const icon = new TrayIcon('/app/icon.png', open, () => [describeLoginItem(onLoginItem)]);
  const [tray] = Tray.all;
  if (tray === undefined) throw new Error('there is no icon');
  return { icon, tray, open, onLoginItem };
}

describe('TrayIcon', () => {
  it('brings the window back, by a click and from its menu', () => {
    const { tray, open } = createTray();
    tray.emit('click');
    expect(open).toHaveBeenCalledOnce();
    choose(tray.menu, 'Open Plexara Desktop');
    expect(open).toHaveBeenCalledTimes(2);
    expect(tray.menu.at(-1)).toEqual({ role: 'quit' }); // or nobody could end the app
  });

  it('has the icon in the sizes of a taskbar', () => {
    const image = createTray().tray.icon as InstanceType<typeof electron.FakeImage>;
    expect(image.representations).toEqual([
      { scaleFactor: 1, width: 16, height: 16, buffer: '/app/icon.png 16x16' },
      { scaleFactor: 1.5, width: 24, height: 24, buffer: '/app/icon.png 24x24' },
      { scaleFactor: 2, width: 32, height: 32, buffer: '/app/icon.png 32x32' },
    ]);
  });

  it('says how much is unread', () => {
    const { icon, tray } = createTray();
    expect(tray.setToolTip).toHaveBeenLastCalledWith('Plexara Desktop');
    icon.showCount(3);
    expect(tray.setToolTip).toHaveBeenLastCalledWith('Plexara Desktop, 3 unread');
    icon.showCount(3);
    expect(tray.setToolTip).toHaveBeenCalledTimes(2);
    icon.showCount(0);
    expect(tray.setToolTip).toHaveBeenLastCalledWith('Plexara Desktop');
  });

  it('shows in its menu whether the app starts at login', () => {
    app.isPackaged = true;
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }));
    const { icon, tray, onLoginItem } = createTray();
    const isChecked = () => tray.menu.find((it) => it.label === 'Start at Login')?.checked;
    expect(isChecked()).toBe(false);
    choose(tray.menu, 'Start at Login');
    expect(onLoginItem).toHaveBeenCalledOnce();
    icon.refresh();
    expect(isChecked()).toBe(true);
    vi.unstubAllGlobals();
  });
});
