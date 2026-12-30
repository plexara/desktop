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
import type { WebContents } from 'electron';

import { stripHeight } from '../shared/shell.ts';
import type { Action } from '../shared/shell.ts';
import { readAction } from './actions.ts';
import { answerLogo, appPageUrl } from './app-page.ts';
import { fetchLogo } from './branding.ts';
import type { Fetch, Logo } from './branding.ts';
import { checkSystem } from './check-system.ts';
import { permitPage, permitSession } from './confine.ts';
import { openOutside as openAddress } from './external.ts';
import type { WholeFile } from './file.ts';
import { readLink } from './links.ts';
import { showEditMenu, showMoreMenu, showTabMenu } from './menus.ts';
import { readPlace, smallest } from './place.ts';
import { describeShell } from './shell-state.ts';
import type { Offer } from './shell-state.ts';
import { SignIn } from './sign-in.ts';
import type { System, Systems } from './systems.ts';
import { Tab } from './tab.ts';
import type { Vault } from './vault.ts';

export interface ShellOptions {
  systems: Systems;
  vault: Vault;
  placeFile: WholeFile;
}

const preload = join(import.meta.dirname, 'preload.cjs');
const webPreferences = { sandbox: true, contextIsolation: true, nodeIntegration: false } as const;

/** The window with its tabs: what is open, what is active, and what a link offers. */
export class Shell {
  readonly #systems: Systems;
  readonly #vault: Vault;
  readonly #placeFile: WholeFile;
  readonly #tabs = new Map<string, Tab>();
  /** By the address that the page uses. A new logo has a new address, so that the page draws it. */
  readonly #logos = new Map<string, Logo>();
  readonly #logoAddresses = new Map<string, string>();
  #window: BrowserWindow | undefined;
  #activeId: string | undefined;
  #renamingId: string | undefined;
  #offer: Offer | undefined;

  constructor({ systems, vault, placeFile }: ShellOptions) {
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
    for (const system of systems.all) this.#createTab(system);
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
      this.#offer = { origin: link.origin, name: link.name };
    }
    await this.show();
    this.#draw();
  }

  select(id: string): void {
    if (!this.#tabs.has(id)) return;
    this.#activeId = id;
    if (this.#offer?.check !== 'checking') this.#offer = undefined;
    this.#draw();
    this.activeContents?.focus();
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
    return tab?.phase.kind === 'open' ? tab.view.webContents : undefined;
  }

  async reload(): Promise<void> {
    await this.#activeTab?.reload();
  }

  /** Answers the page's request for a logo that it was told of. */
  answer(address: string): Response | undefined {
    const logo = this.#logos.get(address);
    return logo && answerLogo(logo);
  }

  wake(): void {
    for (const tab of this.#tabs.values()) void tab.wake();
  }

  /**
   * Waits for what must not be cut off by the end of the app. A renewal replaces the credential at
   * the system, and the old one is worth nothing a minute later.
   */
  async settle(): Promise<void> {
    await Promise.all([...this.#tabs.values()].map((tab) => tab.signIn.settle()));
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
          this.#systems.all.filter((system) => action.ids.includes(system.id)),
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
      default:
        await this.#answerScreen(action.do);
    }
    this.#draw();
  }

  /** The buttons of a screen mean what the screen is about. */
  async #answerScreen(answer: 'cancel' | 'retry' | 'sign-in'): Promise<void> {
    if (this.#offer !== undefined) {
      if (answer === 'retry') await this.#addOffer(this.#offer.name);
      else this.#offer = undefined;
    } else if (answer === 'sign-in') this.#activeTab?.startSignIn();
    else if (answer === 'cancel') this.#activeTab?.cancelSignIn();
    else await this.#activeTab?.open();
  }

  /** Nothing is asked of the address before the person agreed to it. */
  async #addOffer(name: string): Promise<void> {
    const offer = this.#offer;
    if (offer === undefined || offer.check === 'checking') return;
    const checking: Offer = { origin: offer.origin, name, check: 'checking' };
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
      rename: () => {
        this.#renamingId = id;
        this.#window?.webContents.focus();
        this.#draw();
      },
      reload: () => void tab.reload(),
      move: (step) => void this.#act({ do: 'move', id, place: place + step }),
      signOut: () => void tab.signOut(),
      remove: () => void this.#remove(system, tab),
    });
  }

  async #remove(system: System, tab: Tab): Promise<void> {
    if (this.#window === undefined) return;
    const { response } = await dialog.showMessageBox(this.#window, {
      type: 'warning',
      message: `Remove ${system.name}?`,
      detail: `This computer is signed out of ${new URL(system.origin).host}, and what the app stored for it is deleted. To add it again, you need its setup page.`,
      buttons: ['Remove', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0 || !this.#tabs.has(system.id)) return;
    const place = this.#systems.all.indexOf(system);
    await tab.signOut();
    this.#window.contentView.removeChildView(tab.view);
    this.#tabs.delete(system.id);
    this.#forgetLogo(system.id);
    tab.close();
    await this.#systems.remove(system.id);
    if (this.#activeId === system.id) {
      const { all } = this.#systems;
      this.#activeId = (all[place] ?? all.at(-1))?.id;
    }
    this.#draw();
    await this.#sessionOf(system).clearData();
  }

  #sessionOf(system: System) {
    return session.fromPartition(`persist:system-${system.id}`);
  }

  #createTab(system: System): Tab {
    const systemSession = this.#sessionOf(system);
    permitSession(systemSession, system.origin);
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
      onChange: () => {
        this.#layOut();
        this.#draw();
      },
      openOutside,
      openWindow: () => ({
        action: 'allow',
        outlivesOpener: true,
        createWindow: (options) => this.#createSecondWindow(options, system, tab),
      }),
    });
    this.#tabs.set(system.id, tab);
    watchPage(tab.view.webContents);
    this.#window?.contentView.addChildView(tab.view);
    this.#layOut();
    void tab.open();
    void this.#findLogo(system);
    return tab;
  }

  async #findLogo({ id, origin }: System): Promise<void> {
    const logo = await fetchLogo(origin, nativeTheme.shouldUseDarkColors, fetchPublic);
    if (logo === undefined || !this.#tabs.has(id)) return;
    this.#forgetLogo(id);
    const address = `logo/${randomUUID()}`;
    this.#logoAddresses.set(id, address);
    this.#logos.set(new URL(address, appPageUrl).href, logo);
    this.#draw();
  }

  #forgetLogo(id: string): void {
    this.#logos.delete(new URL(this.#logoAddresses.get(id) ?? '', appPageUrl).href);
    this.#logoAddresses.delete(id);
  }

  /** A second window of a system, for "Open in a new tab" in the portal. */
  #createSecondWindow(
    options: Electron.BrowserWindowConstructorOptions,
    system: System,
    tab: Tab,
  ): WebContents {
    const window = new BrowserWindow({ ...options, width: 1100, height: 760, title: system.name });
    const contents = window.webContents;
    permitPage(contents, {
      origin: system.origin,
      mayOpen: (url) => tab.mayOpen(url, contents),
      openOutside,
      openWindow: () => ({
        action: 'allow',
        outlivesOpener: true,
        createWindow: (next) => this.#createSecondWindow(next, system, tab),
      }),
    });
    watchPage(contents);
    return contents;
  }

  async #createWindow(): Promise<void> {
    const place = readPlace(
      await this.#placeFile.read(),
      screen.getAllDisplays().map((display) => display.workArea),
    );
    // Two links at once must not make two windows.
    if (this.#window !== undefined) return;
    const { isMaximized, ...bounds } = place;
    const window = new BrowserWindow({
      ...bounds,
      minWidth: smallest.width,
      minHeight: smallest.height,
      title: app.name,
      titleBarStyle: 'hidden',
      titleBarOverlay: this.#overlay(),
      trafficLightPosition: { x: 18, y: 17 },
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#15181d' : '#f3f5f7',
      webPreferences: { ...webPreferences, preload },
    });
    this.#window = window;
    if (isMaximized) window.maximize();
    for (const tab of this.#tabs.values()) window.contentView.addChildView(tab.view);
    window.on('resize', () => {
      this.#layOut();
    });
    window.on('close', () => {
      const saved = { bounds: window.getNormalBounds(), isMaximized: window.isMaximized() };
      void this.#placeFile.write(JSON.stringify(saved));
      // The pages belong to the tabs and stay, for the next window.
      for (const tab of this.#tabs.values()) window.contentView.removeChildView(tab.view);
    });
    window.on('closed', () => {
      this.#window = undefined;
    });
    watchPage(window.webContents);
    this.#layOut();
    await window.loadURL(appPageUrl);
  }

  #overlay() {
    return nativeTheme.shouldUseDarkColors
      ? { color: '#0f1216', symbolColor: '#e4e8ed', height: stripHeight - 1 }
      : { color: '#e4e8ed', symbolColor: '#1a1f26', height: stripHeight - 1 };
  }

  #layOut(): void {
    if (this.#window === undefined) return;
    const { width, height } = this.#window.contentView.getBounds();
    for (const tab of this.#tabs.values()) {
      const y = tab.isFullScreen ? 0 : stripHeight;
      tab.view.setBounds({ x: 0, y, width, height: Math.max(0, height - y) });
    }
  }

  #draw(): void {
    const state = describeShell({
      platform: process.platform,
      systems: this.#systems.all,
      phases: new Map([...this.#tabs].map(([id, tab]) => [id, tab.phase])),
      logos: this.#logoAddresses,
      activeId: this.#activeId,
      renamingId: this.#renamingId,
      offer: this.#offer,
    });
    for (const [id, tab] of this.#tabs) {
      tab.view.setVisible(id === this.#activeId && state.screen.kind === 'open');
    }
    this.#window?.webContents.send('shell:state', state);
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

/** Whether an offer came to its end, so that the next link may take its place. */
function isProblem({ check }: Offer): boolean {
  return check !== undefined && check !== 'checking' && check !== 'ready';
}

function openOutside(address: string): void {
  void openAddress(address, (checked) => shell.openExternal(checked));
}

/** What a browser does for every page: a menu to copy and paste, and a question before work is lost. */
function watchPage(contents: WebContents): void {
  contents.on('context-menu', (_event, parameters) => {
    showEditMenu(contents, parameters);
  });
  contents.on('will-prevent-unload', (event) => {
    const answer = dialog.showMessageBoxSync({
      type: 'question',
      message: 'Leave this page?',
      detail: 'What you did not save is lost.',
      buttons: ['Leave', 'Stay'],
      defaultId: 1,
      cancelId: 1,
    });
    if (answer === 0) event.preventDefault(); // prevents the page from staying
  });
}
