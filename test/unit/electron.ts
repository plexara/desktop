/** The parts of Electron that the window and the tabs use, without a screen. */
import { EventEmitter } from 'node:events';

import type { MenuItemConstructorOptions, Rectangle } from 'electron';
import { vi } from 'vitest';

type Item = MenuItemConstructorOptions;

// A mistake in the code, as the mutation tests make them, must not end a real process.
process.kill = () => {
  throw new Error('a unit test sends no signal');
};

export class FakeContents extends EventEmitter {
  url = '';
  zoomLevel = 0;
  readonly mainFrame = { url: 'plexara-desktop://app/index.html' };
  readonly loadURL = vi.fn((url: string) => {
    if (this.#isDestroyed) throw new TypeError('Object has been destroyed');
    this.url = url;
    this.emit('did-navigate', {}, url, 200);
    return Promise.resolve();
  });
  readonly reload = vi.fn();
  readonly focus = vi.fn(() => {
    if (this.#isDestroyed) throw new TypeError('Object has been destroyed');
  });
  readonly forcefullyCrashRenderer = vi.fn();
  /** 0 as without a process, so that no test ends a real one. */
  readonly getOSProcessId = vi.fn(() => 0);
  readonly executeJavaScript = vi.fn<(script: string) => Promise<unknown>>();
  /** Whether the page has work that it asks about before it ends. */
  isUnsaved = false;
  #isDestroyed = false;
  readonly isDestroyed = () => this.#isDestroyed;
  readonly close = vi.fn((options?: { waitForBeforeUnload: boolean }) => {
    if (this.isUnsaved && options?.waitForBeforeUnload === true) {
      const event = {
        defaultPrevented: false,
        preventDefault: () => (event.defaultPrevented = true),
      };
      this.emit('will-prevent-unload', event);
      if (!event.defaultPrevented) return;
    }
    this.#isDestroyed = true;
    this.emit('destroyed');
  });
  readonly send = vi.fn<(channel: string, message: unknown) => void>();
  readonly replaceMisspelling = vi.fn();
  readonly setWindowOpenHandler = vi.fn();
}

export class WebContentsView {
  static readonly all: WebContentsView[] = [];
  readonly webContents = new FakeContents();
  bounds: Partial<Rectangle> = {};
  isVisible = true;
  readonly options: { webPreferences: Record<string, unknown> };

  constructor(options: { webPreferences: Record<string, unknown> }) {
    this.options = options;
    WebContentsView.all.push(this);
  }
  setBounds(bounds: Rectangle) {
    this.bounds = bounds;
  }
  setVisible(isVisible: boolean) {
    this.isVisible = isVisible;
  }
}

export class BrowserWindow extends EventEmitter {
  static readonly all: BrowserWindow[] = [];
  static focused: BrowserWindow | null = null;
  static readonly getFocusedWindow = () => BrowserWindow.focused;
  readonly webContents: FakeContents;
  readonly children = new Set<WebContentsView>();
  readonly options: Record<string, unknown>;
  size = { x: 0, y: 0, width: 1000, height: 700 };
  minimized = false;
  readonly contentView = {
    addChildView: (view: WebContentsView) => this.children.add(view),
    removeChildView: (view: WebContentsView) => this.children.delete(view),
    getBounds: () => this.size,
  };
  readonly loadURL = vi.fn(() => Promise.resolve());
  readonly focus = vi.fn();
  readonly restore = vi.fn();
  readonly maximize = vi.fn();
  readonly setTitleBarOverlay = vi.fn();
  readonly setWindowButtonPosition = vi.fn();
  readonly setTitle = vi.fn();
  readonly isMinimized = () => this.minimized;
  readonly isMaximized = () => false;
  readonly getNormalBounds = () => this.size;

  constructor(options: Record<string, unknown>) {
    super();
    this.options = options;
    this.webContents = (options['webContents'] as FakeContents | undefined) ?? new FakeContents();
    BrowserWindow.all.push(this);
  }
  close() {
    this.emit('close');
    this.emit('closed');
  }
}

/** The menu shown last, and the one of the app. */
export const menus: { app: Item[]; shown: Item[] } = { app: [], shown: [] };
export const Menu = {
  buildFromTemplate: (items: Item[]) => ({
    items,
    popup: () => {
      menus.shown = items;
    },
  }),
  setApplicationMenu: ({ items }: { items: Item[] }) => {
    menus.app = items;
  },
};

/** Chooses an item of a menu, looking into the menus inside it. */
export function choose(items: Item[], label: string): void {
  const all = items.flatMap((item) => [item, ...((item.submenu ?? []) as Item[])]);
  const item = all.find((candidate) => candidate.label === label);
  if (item?.click === undefined || item.enabled === false) throw new Error(`no ${label} to choose`);
  (item.click as () => void)();
}

export class FakeSession extends EventEmitter {
  readonly fetch = vi.fn((address: string, init: RequestInit) => fetch(address, init));
  readonly clearData = vi.fn(() => Promise.resolve());
  readonly clearCodeCaches = vi.fn(() => Promise.resolve());
  readonly setPermissionRequestHandler = vi.fn();
  readonly setPermissionCheckHandler = vi.fn();
  readonly setDevicePermissionHandler = vi.fn();
  readonly setSpellCheckerEnabled = vi.fn();
  readonly protocol = {
    unhandle: vi.fn(),
    handle: vi.fn<(scheme: string, answer: (request: { url: string }) => Response) => void>(),
  };
}
export const sessions = new Map<string, FakeSession>();
export const session = {
  fromPartition: (partition: string) => {
    const found = sessions.get(partition) ?? new FakeSession();
    sessions.set(partition, found);
    return found;
  },
};

export const app = { name: 'Plexara Desktop', isPackaged: false };
export const net = {
  /** A unit test reaches the stand-in, and nothing beyond this computer. */
  fetch: vi.fn((address: string, init: RequestInit) =>
    address.startsWith('http://127.0.0.1:')
      ? fetch(address, init)
      : Promise.reject(new Error('net::ERR_NAME_NOT_RESOLVED')),
  ),
  isOnline: vi.fn(() => true),
};
export const nativeTheme = Object.assign(new EventEmitter(), { shouldUseDarkColors: false });
export const ipcMain = new EventEmitter();
export const clipboard = { writeText: vi.fn(() => Promise.resolve()) };
export const dialog = {
  showMessageBox: vi.fn<(window: unknown, options: object) => Promise<{ response: number }>>(() =>
    Promise.resolve({ response: 1 }),
  ),
  showMessageBoxSync: vi.fn(() => 1),
};
export const screen = {
  getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }],
};
export const shell = {
  openExternal: vi.fn<(address: string) => Promise<void>>(() => Promise.resolve()),
};

/** Forgets what the test before left. */
export function resetElectron(): void {
  WebContentsView.all.length = 0;
  BrowserWindow.all.length = 0;
  BrowserWindow.focused = null;
  menus.app = [];
  menus.shown = [];
  sessions.clear();
  app.isPackaged = false;
  nativeTheme.shouldUseDarkColors = false;
  nativeTheme.removeAllListeners();
  ipcMain.removeAllListeners();
  vi.clearAllMocks();
}
