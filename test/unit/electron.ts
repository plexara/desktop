/** The parts of Electron that the window and the tabs use, without a screen. */
import { EventEmitter } from 'node:events';

import type { MenuItemConstructorOptions, Rectangle } from 'electron';
import { vi } from 'vitest';

type Item = MenuItemConstructorOptions;

// A mistake in the code, as the mutation tests make them, must not end a real process.
process.kill = () => {
  throw new Error('a unit test sends no signal');
};

interface Frame {
  url: string;
  origin: string;
  executeJavaScript?: (script: string) => Promise<unknown>;
}

/** The messages of one page. */
class FakeIpc extends EventEmitter {
  readonly #answers = new Map<string, (event: object, value: unknown) => unknown>();
  readonly handle = (channel: string, answer: (event: object, value: unknown) => unknown) => {
    this.#answers.set(channel, answer);
  };
  readonly ask = (channel: string, event: object, value?: unknown) =>
    Promise.resolve(this.#answers.get(channel)?.(event, value));
}

export class FakeContents extends EventEmitter {
  url = '';
  zoomLevel = 0;
  /** What a page is told to run, as if it did so itself. */
  readonly runInPage = vi.fn<(script: string) => Promise<unknown>>(() => Promise.resolve());
  readonly mainFrame: Frame = {
    url: 'plexara-desktop://app/index.html',
    origin: 'null',
    executeJavaScript: this.runInPage,
  };
  readonly ipc = new FakeIpc();
  readonly getURL = () => this.url;
  readonly loadURL = vi.fn((url: string) => {
    if (this.#isDestroyed) throw new TypeError('Object has been destroyed');
    this.url = url;
    Object.assign(this.mainFrame, { url, origin: new URL(url).origin });
    this.emit('did-navigate', {}, url, 200);
    return Promise.resolve();
  });
  readonly reload = vi.fn();
  readonly navigationHistory = {
    canGoBack: vi.fn(() => false),
    canGoForward: vi.fn(() => false),
    goBack: vi.fn(),
    goForward: vi.fn(),
  };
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
  /** What the preload in the page sends, from its top frame when no other is named. */
  say(channel: string, value?: unknown, senderFrame: Frame | null = this.mainFrame): void {
    this.ipc.emit(channel, { senderFrame }, value);
  }
  ask(channel: string, senderFrame: Frame | null = this.mainFrame): Promise<unknown> {
    return this.ipc.ask(channel, { senderFrame });
  }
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
  static readonly getAllWindows = () => BrowserWindow.all;
  readonly webContents: FakeContents;
  readonly children = new Set<WebContentsView>();
  readonly options: Record<string, unknown>;
  size = { x: 0, y: 0, width: 1000, height: 700 };
  minimized = false;
  readonly contentView = {
    addChildView: (view: WebContentsView) => {
      // As on Windows and Linux, where the native view goes with its page.
      if (view.webContents.isDestroyed()) throw new Error('a destroyed child view');
      this.children.add(view);
    },
    removeChildView: (view: WebContentsView) => this.children.delete(view),
    getBounds: () => this.size,
  };
  readonly loadURL = vi.fn(() => Promise.resolve());
  readonly focus = vi.fn();
  readonly restore = vi.fn();
  readonly maximize = vi.fn();
  readonly setTitleBarOverlay = vi.fn();
  readonly setWindowButtonPosition = vi.fn();
  readonly setOverlayIcon = vi.fn();
  readonly setTitle = vi.fn();
  /** Whether the person works in it, and not in another program. */
  hasFocus = true;
  readonly isFocused = () => this.hasFocus;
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
  (item.click as (item: object) => void)({ checked: item.checked !== true });
}

export class Notification extends EventEmitter {
  static readonly all: Notification[] = [];
  static readonly isSupported = vi.fn(() => true);
  readonly options: Record<string, unknown>;
  readonly show = vi.fn();
  readonly close = vi.fn();

  constructor(options: Record<string, unknown>) {
    super();
    this.options = options;
    Notification.all.push(this);
  }
}

export class Tray extends EventEmitter {
  static readonly all: Tray[] = [];
  readonly icon: unknown;
  menu: Item[] = [];
  readonly setToolTip = vi.fn<(text: string) => void>();
  readonly setContextMenu = ({ items }: { items: Item[] }) => {
    this.menu = items;
  };

  constructor(icon: unknown) {
    super();
    this.icon = icon;
    Tray.all.push(this);
  }
}

export class FakeImage {
  readonly name: string;
  readonly representations: object[] = [];

  constructor(name: string) {
    this.name = name;
  }
  resize({ width, height }: { width: number; height: number }) {
    return { toPNG: () => `${this.name} ${String(width)}x${String(height)}` };
  }
  addRepresentation(representation: object) {
    this.representations.push(representation);
  }
}
export const nativeImage = {
  createEmpty: () => new FakeImage(''),
  createFromPath: (path: string) => new FakeImage(path),
  createFromBitmap: vi.fn<(pixels: Buffer, options: object) => FakeImage>(
    () => new FakeImage('bitmap'),
  ),
};

export class FakeSession extends EventEmitter {
  readonly fetch = vi.fn((address: string, init: RequestInit) => fetch(address, init));
  readonly clearData = vi.fn(() => Promise.resolve());
  readonly clearCodeCaches = vi.fn(() => Promise.resolve());
  readonly setPermissionRequestHandler = vi.fn();
  readonly setPermissionCheckHandler = vi.fn();
  readonly setDevicePermissionHandler = vi.fn();
  readonly setSpellCheckerEnabled = vi.fn();
  readonly registerPreloadScript = vi.fn();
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

export const app = Object.assign(new EventEmitter(), {
  name: 'Plexara Desktop',
  quit: vi.fn(),
  exit: vi.fn(),
  relaunch: vi.fn(),
  getVersion: () => '1.0.0',
  isPackaged: false,
  setBadgeCount: vi.fn(),
  /** Where the settings of the person are, on Linux. */
  appData: '',
  getPath: () => app.appData,
  languages: ['en-US'],
  getPreferredSystemLanguages: () => app.languages,
  opensAtLogin: false,
  getLoginItemSettings: () => ({ openAtLogin: app.opensAtLogin }),
  setLoginItemSettings: vi.fn(({ openAtLogin }: { openAtLogin: boolean }) => {
    app.opensAtLogin = openAtLogin;
  }),
});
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
export const systemPreferences = { registerDefaults: vi.fn<(defaults: object) => void>() };
export const ipcMain = new EventEmitter();
export const clipboard = { writeText: vi.fn(() => Promise.resolve()) };
export const autoUpdater = new EventEmitter();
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
  Notification.all.length = 0;
  Tray.all.length = 0;
  menus.app = [];
  menus.shown = [];
  sessions.clear();
  app.removeAllListeners();
  app.isPackaged = false;
  app.opensAtLogin = false;
  app.languages = ['en-US'];
  nativeTheme.shouldUseDarkColors = false;
  nativeTheme.removeAllListeners();
  ipcMain.removeAllListeners();
  vi.clearAllMocks();
}
