import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { join } from 'node:path';

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  net,
  screen,
  session,
  shell,
} from 'electron';
import type { WebContents, WebContentsView } from 'electron';

import { portalHome } from '../shared/portal.ts';
import { barHeights } from '../shared/shell.ts';
import type { Action, Bar, Move, ShellState, Typed } from '../shared/shell.ts';
import { readAction } from './actions.ts';
import { Alerts } from './alerts.ts';
import { answerLogo, appPageUrl } from './app-page.ts';
import { fetchLogo } from './branding.ts';
import type { Fetch, Logo } from './branding.ts';
import { checkSystem } from './check-system.ts';
import { permitSession } from './confine.ts';
import { openOutside as openAddress } from './external.ts';
import type { WholeFile } from './file.ts';
import { readAddress, readLink, readName } from './links.ts';
import { showEditMenu, showMoreMenu, showTabMenu } from './menus.ts';
import type { OwnItems } from './menus.ts';
import { readPlace, smallest } from './place.ts';
import { describeShell } from './shell-state.ts';
import type { Offer } from './shell-state.ts';
import { SignIn } from './sign-in.ts';
import type { System, Systems } from './systems.ts';
import { goThrough, pagePreferences, Tab } from './tab.ts';
import type { Vault } from './vault.ts';

export interface ShellOptions {
  systems: Systems;
  vault: Vault;
  placeFile: WholeFile;
  /** Makes a bitmap of a logo, away from the page of the app. */
  drawLogo: (logo: Logo) => Promise<Logo | undefined>;
  /** Shows how much is unread in all systems. The window is missing while it is closed. */
  showCount: (count: number, window: BrowserWindow | undefined) => void;
  /** The items of a menu that are about the app, and not about a system. */
  ownItems: OwnItems;
}

const quietAfterStay = 3000;
const countAgainEvery = 5000;
const preload = join(import.meta.dirname, 'preload.cjs');
const portalPreload = join(import.meta.dirname, 'portal-preload.cjs');
const webPreferences = { sandbox: true, contextIsolation: true, nodeIntegration: false } as const;

/** The window with its tabs: what is open, what is active, and what is about to be added. */
export class Shell {
  readonly #systems: Systems;
  readonly #vault: Vault;
  readonly #placeFile: WholeFile;
  readonly #drawLogo: ShellOptions['drawLogo'];
  readonly #showCount: ShellOptions['showCount'];
  readonly #ownItems: ShellOptions['ownItems'];
  /** What got the keyboard last: the page in sight, or the page of the app. */
  #withKeyboard: WebContents | undefined;
  /** The page below the tabs, when there is no screen of the app in its place. */
  #inSight: WebContents | undefined;
  /** Whether the app ends. No window may open then, because it would close at once. */
  #isEnding = false;
  /** Removals that have not ended. */
  readonly #running = new Set<Promise<void>>();
  /** Until when a system may not ask again about unsaved work. */
  readonly #quietUntil = new Map<string, number>();
  readonly #tabs = new Map<string, Tab>();
  /** By the address that the page uses. A new logo has a new address, so that the page draws it. */
  readonly #logos = new Map<string, Logo>();
  readonly #logoAddresses = new Map<string, string>();
  #window: BrowserWindow | undefined;
  #activeId: string | undefined;
  #renamingId: string | undefined;
  #offer: Offer | undefined;
  #typed: Typed | undefined;
  #bar: Bar = 'title';
  /** What the icon of the app shows, and the window it was shown for. */
  #counted: { count: number; window: BrowserWindow | undefined } = { count: 0, window: undefined };

  constructor(options: ShellOptions) {
    const { systems, vault, placeFile, drawLogo, showCount, ownItems } = options;
    this.#drawLogo = drawLogo;
    this.#showCount = showCount;
    this.#ownItems = ownItems;
    this.#systems = systems;
    this.#vault = vault;
    this.#placeFile = placeFile;
    this.#activeId = systems.all[0]?.id;
    ipcMain.on('shell:ready', (event) => {
      if (this.#isOwnPage(event)) this.#draw();
    });
    ipcMain.on('shell:act', (event, message: unknown) => {
      const action = this.#isOwnPage(event) ? readAction(message) : undefined;
      if (action !== undefined) void this.#act(action);
    });
    nativeTheme.on('updated', () => {
      for (const system of this.#systems.all) void this.#findLogo(system);
      // On macOS the window has its own buttons and nothing to color.
      if (process.platform !== 'darwin') this.#window?.setTitleBarOverlay(this.#overlay());
    });
    // Without this, Electron ends the app with its last window. It goes on, to count and notify.
    app.on('window-all-closed', () => {
      this.#endWithoutSystem();
    });
    for (const system of systems.all) this.#createTab(system);
    // Chromium lets every page and frame set the number on the icon (`navigator.setAppBadge`), and
    // tells nobody. So the right one is set again and again.
    setInterval(() => {
      this.#showCount(this.#counted.count, this.#window);
    }, countAgainEvery);
  }

  /** Brings the window to the front, and makes it when there is none. */
  async show(): Promise<void> {
    if (this.#window === undefined) {
      await this.#createWindow();
      return;
    }
    if (this.#window.isMinimized()) this.#window.restore();
    this.#window.focus();
  }

  async openLink(text: string): Promise<void> {
    const link = readLink(text, !app.isPackaged);
    if (link === undefined) return;
    const system = this.#systems.find(link.origin);
    if (link.kind === 'auth') {
      const tab = system === undefined ? undefined : this.#tabs.get(system.id);
      // A sign-in that this app did not begin is ignored, without a sign of it.
      if (system === undefined || tab?.signIn.expects(link.state) !== true) return;
      this.select(system.id);
      await this.show();
      await tab.finishSignIn(link.code);
      return;
    }
    if (system !== undefined) this.select(system.id);
    // One offer at a time: a page could open many links to tire the person.
    else if (this.#offer === undefined || isProblem(this.#offer)) {
      this.#offer = { origin: link.origin, name: link.name, isTyped: false };
      this.#typed = undefined;
    }
    await this.show();
    this.#draw();
  }

  select(id: string): void {
    if (!this.#tabs.has(id)) return;
    this.#activeId = id;
    this.#typed = undefined;
    this.#renamingId = undefined;
    if (this.#offer?.check !== 'checking') this.#offer = undefined;
    this.#withKeyboard = undefined; // the tab may have it, which was clicked
    this.#draw();
  }

  /** Asks the person for the address of another system. */
  async startAdding(): Promise<void> {
    if (this.#isEnding) return;
    this.#renamingId = undefined;
    if (this.#offer?.check !== 'checking') {
      this.#offer = undefined;
      this.#typed ??= { address: '', isWrong: false };
    }
    await this.show();
    this.#draw();
    this.#window?.webContents.focus(); // the page of a system has the keyboard
  }

  /** Selects a tab by its place, or the one `step` further. */
  selectPlace(place: number): void {
    const system = this.#systems.all[place];
    if (system !== undefined) this.select(system.id);
  }

  selectNext(step: 1 | -1): void {
    const { all } = this.#systems;
    const place = all.findIndex((system) => system.id === this.#activeId);
    this.selectPlace((place + step + all.length) % all.length);
  }

  /** The page that View > Reload and the zoom act on. */
  get activeContents(): WebContents | undefined {
    const tab = this.#activeTab;
    // While the app ends, a page may have ended before the next one asks.
    const hasPage = tab?.phase.kind === 'open' && !tab.contents.isDestroyed();
    return this.#secondInFront ?? (hasPage ? tab.contents : undefined);
  }

  async reload(): Promise<void> {
    const second = this.#secondInFront;
    if (this.#activeId !== undefined) this.#quietUntil.delete(this.#activeId);
    if (second === undefined) await this.#activeTab?.reload();
    else second.reload();
  }

  /** Takes the page that the person works in to the one before it, or back from there. */
  go(move: Move): void {
    const second = this.#secondInFront;
    if (this.#activeId !== undefined) this.#quietUntil.delete(this.#activeId);
    if (second !== undefined) goThrough(second, move);
    else if (this.#inSight !== undefined) this.#activeTab?.go(move);
  }

  /** The page of a second window, when that is the one the person works in. */
  get #secondInFront(): WebContents | undefined {
    const window = BrowserWindow.getFocusedWindow();
    return window === null || window === this.#window ? undefined : window.webContents;
  }

  /** Answers the page's request for a logo that it was told of. */
  answer(address: string): Response | undefined {
    const logo = this.#logos.get(address);
    return logo && answerLogo(logo);
  }

  wake(): void {
    for (const tab of this.#tabs.values()) void tab.wake();
  }

  /** Ends every page before the app ends. Answers whether the person let them all go. */
  async leave(): Promise<boolean> {
    this.#quietUntil.clear();
    for (const [id, tab] of this.#tabs) {
      if (await tab.leave()) continue;
      for (const other of this.#tabs.values()) other.comeBack();
      this.select(id);
      await this.show();
      return false;
    }
    return true;
  }

  /**
   * Waits for what must not be cut off by the end of the app. A renewal replaces the credential at
   * the system, and the old one is worth nothing a minute later.
   */
  async settle(): Promise<void> {
    this.#isEnding = true;
    await Promise.all([...this.#running]);
    await Promise.all([...this.#tabs.values()].map((tab) => tab.settle()));
    await Promise.all([this.#vault.settle(), this.#systems.settle(), this.#placeFile.settle()]);
  }

  get #activeTab(): Tab | undefined {
    return this.#activeId === undefined ? undefined : this.#tabs.get(this.#activeId);
  }

  async #act(action: Action): Promise<void> {
    switch (action.do) {
      case 'select':
        this.select(action.id);
        return;
      case 'tab-menu':
        this.#showTabMenu(action.id);
        return;
      case 'more':
        showMoreMenu(
          this.#describe().tabs.filter((tab) => action.ids.includes(tab.id)),
          (id) => {
            this.select(id);
          },
        );
        return;
      case 'rename':
        this.#renamingId = undefined;
        await this.#systems.rename(action.id, action.name);
        break;
      case 'move':
        await this.#systems.move(action.id, action.place);
        break;
      case 'add':
        await this.#addOffer(action.name);
        break;
      case 'find':
        this.#find(action.address);
        break;
      case 'start-adding':
        await this.startAdding();
        return;
      default:
        await this.#press(action.do);
    }
    this.#draw();
  }

  async #press(button: Move | 'cancel' | 'retry' | 'sign-in'): Promise<void> {
    if (button === 'back' || button === 'forward') {
      this.go(button);
      this.#withKeyboard = undefined; // the button took it from the page
    } else await this.#answerScreen(button);
  }

  /** The buttons of a screen mean what the screen is about. */
  async #answerScreen(answer: 'cancel' | 'retry' | 'sign-in'): Promise<void> {
    if (this.#offer !== undefined && answer === 'retry') await this.#addOffer(this.#offer.name);
    else if (this.#offer !== undefined || this.#typed !== undefined) this.#stopAdding();
    else if (this.#activeTab !== undefined) await answerSystem(this.#activeTab, answer);
  }

  #stopAdding(): void {
    this.#offer = undefined;
    this.#typed = undefined;
  }

  /** What the person typed is offered like what a link names, or shown when it is there already. */
  #find(address: string): void {
    if (this.#offer !== undefined) return;
    const origin = readAddress(address, !app.isPackaged);
    const system = origin === undefined ? undefined : this.#systems.find(origin);
    if (system !== undefined) this.select(system.id);
    else if (origin === undefined) this.#typed = { address, isWrong: true };
    else {
      this.#offer = { origin, name: readName(null, origin), isTyped: true };
      this.#typed = undefined;
    }
  }

  /** Nothing is asked of the address before the person agreed to it. */
  async #addOffer(name: string): Promise<void> {
    const offer = this.#offer;
    if (offer === undefined || offer.check === 'checking') return;
    const checking: Offer = { ...offer, name, check: 'checking' };
    this.#offer = checking;
    this.#draw();
    const check = await checkSystem(offer.origin, fetchPublic);
    // The person may have cancelled in the meantime.
    if (this.#offer !== checking) return;
    if (check !== 'ready') {
      this.#offer = { ...checking, check };
      return;
    }
    const system = await this.#systems.add(offer.origin, name);
    this.#offer = undefined;
    this.#activeId = system.id;
    this.#createTab(system).startSignIn();
  }

  #showTabMenu(id: string): void {
    const place = this.#systems.all.findIndex((system) => system.id === id);
    const system = this.#systems.all[place];
    const tab = this.#tabs.get(id);
    if (system === undefined || tab === undefined) return;
    showTabMenu({
      isFirst: place === 0,
      isLast: place === this.#systems.all.length - 1,
      isSignedIn: tab.signIn.isSignedIn,
      addSystem: () => void this.startAdding(),
      rename: () => {
        this.#renamingId = id;
        this.#withKeyboard = this.#window?.webContents; // until the name is there
        this.#withKeyboard?.focus();
        this.#draw();
      },
      reload: () => {
        this.#quietUntil.delete(id);
        void tab.reload();
      },
      move: (step) => void this.#act({ do: 'move', id, place: place + step }),
      signOut: () => void tab.signOut(),
      remove: () => void this.#askToRemove(system, tab),
      ownItems: this.#ownItems,
    });
  }

  /** Keeps something that the end of the app has to wait for. */
  #run(work: Promise<void>): void {
    const done = work.catch(() => undefined).finally(() => this.#running.delete(done));
    this.#running.add(done);
  }

  async #askToRemove(system: System, tab: Tab): Promise<void> {
    if (this.#window === undefined) return;
    const { response } = await dialog.showMessageBox(this.#window, {
      type: 'warning',
      message: `Remove ${system.name}?`,
      detail: `This computer is signed out of ${new URL(system.origin).host}, and what the app stored for it is deleted. To add it again, you need its address.`,
      buttons: ['Remove', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    if (response === 0 && this.#tabs.has(system.id)) this.#run(this.#remove(system, tab));
  }

  async #remove(system: System, tab: Tab): Promise<void> {
    const place = this.#systems.all.indexOf(system);
    await tab.signOut();
    this.#takeAway(tab.view);
    this.#tabs.delete(system.id);
    this.#forgetLogo(system.id);
    tab.close();
    await this.#systems.remove(system.id);
    if (this.#activeId === system.id) {
      const { all } = this.#systems;
      this.#activeId = (all[place] ?? all.at(-1))?.id;
    }
    this.#draw();
    if (this.#window === undefined) this.#endWithoutSystem(); // closed in the meantime
  }

  /**
   * An app without a window and a system has nothing to do, and on many Linux desktops nobody would
   * see it. On macOS it is in the Dock, as every app is there.
   */
  #endWithoutSystem(): void {
    if (process.platform !== 'darwin' && this.#systems.all.length === 0) app.quit();
  }

  /** The window may have been closed in the meantime. */
  #takeAway(view: WebContentsView | undefined): void {
    if (view !== undefined) this.#window?.contentView.removeChildView(view);
  }

  #createTab(system: System): Tab {
    const systemSession = session.fromPartition(`persist:system-${system.id}`);
    permitSession(systemSession, system.origin);
    systemSession.registerPreloadScript({
      type: 'frame',
      filePath: portalPreload,
      matches: [`${system.origin}${portalHome}*`],
    });
    const tab: Tab = new Tab({
      system,
      session: systemSession,
      signIn: new SignIn({
        origin: system.origin,
        device: hostname(),
        credential: {
          get: () => this.#vault.get(system.id),
          set: (credential) => this.#vault.set(system.id, credential),
          delete: () => this.#vault.delete(system.id),
        },
        fetch: (address, options) => systemSession.fetch(address, options),
      }),
      alerts: new Alerts({
        group: system.id,
        name: () => this.#nameOf(system),
        open: (path) => void this.#openAlert(system, tab, path),
      }),
      onChange: () => {
        this.#layOut();
        this.#draw();
      },
      onView: (view, before) => {
        this.#takeAway(before);
        view.setVisible(false);
        this.#window?.contentView.addChildView(view);
        this.#watchPage(view.webContents, system);
        this.#layOut();
      },
      openOutside,
      openWindow: () => ({
        action: 'allow',
        outlivesOpener: true,
        createWindow: (options) => this.#createSecondWindow(options, system, tab),
      }),
    });
    this.#tabs.set(system.id, tab);
    this.#layOut();
    void tab.open();
    void this.#findLogo(system);
    return tab;
  }

  /** A notification was clicked. The window can be closed, or behind the others. */
  async #openAlert(system: System, tab: Tab, path: string): Promise<void> {
    this.select(system.id);
    await this.show();
    await tab.openPath(path);
  }

  async #findLogo({ id, origin }: System): Promise<void> {
    const isDark = nativeTheme.shouldUseDarkColors;
    const logo = await fetchLogo(origin, isDark, fetchPublic);
    const drawn = logo && (await this.#drawLogo(logo));
    // The colors may have changed in the meantime, and then a newer one is on its way.
    if (drawn === undefined || isDark !== nativeTheme.shouldUseDarkColors) return;
    if (!this.#tabs.has(id)) return;
    this.#forgetLogo(id);
    const address = `logo/${randomUUID()}`;
    this.#logoAddresses.set(id, address);
    this.#logos.set(new URL(address, appPageUrl).href, drawn);
    this.#draw();
  }

  #forgetLogo(id: string): void {
    this.#logos.delete(new URL(this.#logoAddresses.get(id) ?? '', appPageUrl).href);
    this.#logoAddresses.delete(id);
  }

  /**
   * A second window of a system, for "Open in a new tab" in the portal. The page chose the rest of
   * `options`: a window without a frame, above all others, or one that cannot be closed.
   */
  #createSecondWindow(
    { webContents }: Electron.BrowserWindowConstructorOptions & { webContents?: WebContents },
    system: System,
    tab: Tab,
  ): WebContents {
    const options = { webContents, webPreferences: pagePreferences, title: this.#nameOf(system) };
    const window = new BrowserWindow({ ...options, width: 1100, height: 760 });
    window.on('page-title-updated', (event) => {
      event.preventDefault(); // the page would take the name of the app, or of another system
      window.setTitle(this.#nameOf(system));
    });
    window.webContents.on('content-bounds-updated', (event) => {
      event.preventDefault(); // nor does it choose its size and place
    });
    tab.adopt(window.webContents);
    this.#watchPage(window.webContents, system);
    return window.webContents;
  }

  /** What a browser does for every page: a menu to copy and paste, and a question before work is lost. */
  #watchPage(contents: WebContents, system: System): void {
    contents.on('context-menu', (_event, parameters) => {
      showEditMenu(contents, parameters);
    });
    contents.on('will-prevent-unload', (event) => {
      if (this.#mayLeave(system))
        event.preventDefault(); // prevents the page from staying
      else this.#tabs.get(system.id)?.stay(contents);
    });
  }

  /** Asks the person about what is not saved in a page. */
  #mayLeave(system: System): boolean {
    // A page can ask without end, and each question stops every tab. It stays for the moment.
    if (Date.now() < (this.#quietUntil.get(system.id) ?? 0)) return false;
    this.select(system.id); // the question is about what is in sight
    const answer = dialog.showMessageBoxSync({
      type: 'question',
      message: `Leave this page of ${this.#nameOf(system)}?`,
      detail: 'What you did not save is lost.',
      buttons: ['Leave', 'Stay'],
      defaultId: 1,
      cancelId: 1,
    });
    if (answer === 0) return true;
    this.#quietUntil.set(system.id, Date.now() + quietAfterStay);
    return false;
  }

  /** The person may have changed it since the tab was made. */
  #nameOf(system: System): string {
    return this.#systems.find(system.origin)?.name ?? system.name;
  }

  async #createWindow(): Promise<void> {
    const place = readPlace(
      await this.#placeFile.read(),
      screen.getAllDisplays().map((display) => display.workArea),
    );
    // Two links at once must not make two windows.
    if (this.#window !== undefined) return;
    const { isMaximized, ...bounds } = place;
    this.#bar = this.#describe().bar;
    const window = new BrowserWindow({
      ...bounds,
      minWidth: smallest.width,
      minHeight: smallest.height,
      title: app.name,
      titleBarStyle: 'hidden',
      titleBarOverlay: this.#overlay(),
      trafficLightPosition: this.#buttonPosition(),
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#15181d' : '#f3f5f7',
      webPreferences: { ...webPreferences, preload },
    });
    this.#window = window;
    window.on('focus', () => {
      this.#withKeyboard = undefined; // macOS gives it to the page of the app
      this.#passKeyboard();
    });
    if (isMaximized) window.maximize();
    window.on('resize', () => {
      this.#layOut();
    });
    window.on('close', () => {
      const saved = { bounds: window.getNormalBounds(), isMaximized: window.isMaximized() };
      void this.#placeFile.write(JSON.stringify(saved));
      // The pages belong to the tabs and stay, for the next window.
      for (const tab of this.#tabs.values()) {
        tab.leaveScreen();
        if (tab.view !== undefined) window.contentView.removeChildView(tab.view);
      }
    });
    window.on('closed', () => {
      this.#window = undefined;
    });
    window.webContents.on('context-menu', (_event, parameters) => {
      showEditMenu(window.webContents, parameters);
    });
    for (const { view, contents } of this.#tabs.values()) {
      // While the app ends, a page may have ended before the next one asks. If the app stays after
      // all, the tab makes a new one.
      if (view !== undefined && !contents.isDestroyed()) window.contentView.addChildView(view);
    }
    this.#layOut();
    // It fails when the app ends in the same moment.
    await window.loadURL(appPageUrl).catch(() => undefined);
    this.#withKeyboard = undefined; // the page of the app took it
    this.#passKeyboard();
  }

  #overlay() {
    const height = barHeights[this.#bar] - 1;
    return nativeTheme.shouldUseDarkColors
      ? { color: '#0f1216', symbolColor: '#e4e8ed', height }
      : { color: '#e4e8ed', symbolColor: '#1a1f26', height };
  }

  /** In the middle of the bar. The buttons of macOS are 14 pixels high. */
  #buttonPosition() {
    return { x: 18, y: (barHeights[this.#bar] - 14) / 2 };
  }

  #changeBar(bar: Bar): void {
    if (this.#bar === bar) return;
    this.#bar = bar;
    this.#layOut();
    if (process.platform === 'darwin')
      this.#window?.setWindowButtonPosition(this.#buttonPosition());
    else this.#window?.setTitleBarOverlay(this.#overlay());
  }

  #layOut(): void {
    if (this.#window === undefined) return;
    const { width, height } = this.#window.contentView.getBounds();
    for (const tab of this.#tabs.values()) {
      const y = tab.isFullScreen ? 0 : barHeights[this.#bar];
      tab.view?.setBounds({ x: 0, y, width, height: Math.max(0, height - y) });
    }
  }

  #describe(): ShellState {
    return describeShell({
      platform: process.platform,
      systems: this.#systems.all,
      phases: new Map([...this.#tabs].map(([id, tab]) => [id, tab.phase])),
      unread: new Map([...this.#tabs].map(([id, tab]) => [id, tab.unread])),
      moves: new Map([...this.#tabs].map(([id, tab]) => [id, tab.moves])),
      logos: this.#logoAddresses,
      activeId: this.#activeId,
      renamingId: this.#renamingId,
      offer: this.#offer,
      typed: this.#typed,
    });
  }

  #draw(): void {
    const state = this.#describe();
    this.#changeBar(state.bar);
    for (const [id, tab] of this.#tabs) {
      tab.view?.setVisible(id === this.#activeId && state.screen.kind === 'open');
    }
    this.#window?.webContents.send('shell:state', state);
    this.#inSight = state.screen.kind === 'open' ? this.#activeTab?.contents : undefined;
    this.#passKeyboard();
    this.#count(state.tabs.reduce((sum, tab) => sum + tab.unread, 0));
  }

  /** To what comes in sight, but not in front of the program that the person works in. */
  #passKeyboard(): void {
    const page = this.#inSight ?? this.#window?.webContents;
    if (page === this.#withKeyboard || this.#renamingId !== undefined) return;
    if (this.#window?.isFocused() !== true) return; // it comes back here when it is
    this.#withKeyboard = page;
    if (page?.isDestroyed() === false) page.focus();
  }

  /** A new window has nothing on its icon yet. */
  #count(count: number): void {
    const window = this.#window;
    if (count === this.#counted.count && window === this.#counted.window) return;
    this.#counted = { count, window };
    this.#showCount(count, window);
  }

  /** Whether a message is from the page of the app itself, and not from anything in it. */
  #isOwnPage({ sender, senderFrame }: Electron.IpcMainEvent): boolean {
    return (
      sender === this.#window?.webContents &&
      senderFrame === sender.mainFrame &&
      senderFrame.url === appPageUrl
    );
  }
}

const fetchPublic: Fetch = (address, options) => net.fetch(address, options);

async function answerSystem(tab: Tab, answer: 'cancel' | 'retry' | 'sign-in'): Promise<void> {
  if (answer === 'sign-in') tab.startSignIn();
  else if (answer === 'cancel') tab.cancelSignIn();
  else await tab.open();
}

/** Whether an offer came to its end, so that the next link may take its place. */
function isProblem({ check }: Offer): boolean {
  return check !== undefined && check !== 'checking' && check !== 'ready';
}

function openOutside(address: string): void {
  void openAddress(address, (checked) => shell.openExternal(checked));
}
