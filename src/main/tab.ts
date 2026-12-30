import { net, WebContentsView } from 'electron';
import type { Session, WebContents, WindowOpenHandlerResponse } from 'electron';

import type { Problem } from '../shared/shell.ts';
import { permitPage } from './confine.ts';
import type { SignIn } from './sign-in.ts';
import type { System } from './systems.ts';

export type Phase =
  { kind: 'signed-out' | 'waiting' | 'loading' | 'open' } | { kind: 'problem'; problem: Problem };

export interface TabOptions {
  system: System;
  session: Session;
  signIn: SignIn;
  onChange: () => void;
  openOutside: (address: string) => void;
  openWindow: () => WindowOpenHandlerResponse;
}

const home = '/portal/';
const renewEvery = 10 * 60_000; // the cookie lasts 15 minutes
const retryAfter = 30_000;

/** One system: its page, its sign-in, and what the app shows in its place while there is none. */
export class Tab {
  readonly view: WebContentsView;
  readonly signIn: SignIn;
  readonly #options: TabOptions;
  #phase: Phase = { kind: 'loading' };
  #timer: NodeJS.Timeout | undefined;
  /** When each page last asked for a sign-in, to notice one that a new cookie does not settle. */
  readonly #askedAt = new WeakMap<WebContents, number>();
  #isFullScreen = false;
  #isClosed = false;

  constructor(options: TabOptions) {
    this.#options = options;
    this.signIn = options.signIn;
    this.view = new WebContentsView({
      webPreferences: {
        session: options.session,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    permitPage(this.view.webContents, {
      origin: options.system.origin,
      mayOpen: (url) => this.mayOpen(url, this.view.webContents),
      openOutside: options.openOutside,
      openWindow: options.openWindow,
    });
    this.#watch();
  }

  /** Whether the page shows something, as a report, on the whole screen. */
  get isFullScreen(): boolean {
    return this.#isFullScreen;
  }

  get phase(): Phase {
    return this.#phase;
  }

  /** Opens the portal with a new cookie, or shows why it cannot. */
  async open(path = home): Promise<void> {
    if (!this.signIn.isSignedIn) {
      this.#show({ kind: 'signed-out' });
      return;
    }
    if (this.#phase.kind !== 'open') this.#show({ kind: 'loading' });
    const outcome = await this.#renew();
    if (this.#isClosed) return;
    if (outcome === 'done') {
      load(this.view.webContents, this.#options.system.origin + path);
    } else if (outcome !== 'refused') this.#fail(outcome);
  }

  async reload(): Promise<void> {
    if (this.#phase.kind === 'open') this.view.webContents.reload();
    else if (this.#phase.kind === 'problem') await this.open();
  }

  /** Opens the browser for a sign-in. Only the person starts this. */
  startSignIn(): void {
    this.#options.openOutside(this.signIn.start());
    this.#show({ kind: 'waiting' });
  }

  cancelSignIn(): void {
    this.signIn.cancel();
    this.#show({ kind: 'signed-out' });
  }

  async finishSignIn(code: string): Promise<void> {
    this.#show({ kind: 'loading' });
    const outcome = await this.signIn.finish(code);
    if (this.#isClosed) return;
    if (outcome === 'done') await this.open();
    else this.#fail('sign-in-failed');
  }

  async signOut(): Promise<void> {
    clearTimeout(this.#timer);
    this.#show({ kind: 'loading' });
    await this.signIn.end();
    await this.#options.session.clearStorageData();
    if (this.#isClosed) return;
    this.#show({ kind: 'signed-out' });
    // What the page showed must not stay behind the screen.
    load(this.view.webContents, 'about:blank');
  }

  /** Renews at once, for a computer that woke up. */
  async wake(): Promise<void> {
    if (this.#phase.kind === 'open') await this.#renew();
    else if (this.#phase.kind === 'problem') await this.open();
  }

  /** Decides on a page of the system that is about to open. The sign-in pages do not. */
  mayOpen(url: URL, contents: WebContents): boolean {
    if (url.pathname === '/portal/auth/login') {
      void this.#answerLogin(contents, url.searchParams.get('return_to'));
      return false;
    }
    if (url.pathname === '/portal/auth/logout') {
      void this.signOut();
      return false;
    }
    return true;
  }

  close(): void {
    this.#isClosed = true;
    clearTimeout(this.#timer);
    this.view.webContents.close();
  }

  /** The portal asks for a sign-in when its cookie has ended. A new one usually settles it. */
  async #answerLogin(contents: WebContents, returnTo: string | null): Promise<void> {
    const now = Date.now();
    const isAgain = now - (this.#askedAt.get(contents) ?? -Infinity) < 10_000;
    this.#askedAt.set(contents, now);
    if (isAgain) this.#show({ kind: 'signed-out' });
    else if (contents === this.view.webContents) await this.open(this.#readPath(returnTo));
    else if ((await this.#renew()) === 'done') {
      load(contents, this.#options.system.origin + this.#readPath(returnTo));
    }
  }

  /** The path to return to, if it is a page of the portal. */
  #readPath(path: string | null): string {
    const { origin } = this.#options.system;
    const url = path === null ? null : URL.parse(path, origin);
    const isPage = url?.origin === origin && url.pathname.startsWith(home);
    return isPage && !url.pathname.startsWith('/portal/auth/')
      ? url.pathname + url.search + url.hash
      : home;
  }

  async #renew() {
    clearTimeout(this.#timer);
    const outcome = await this.signIn.renew();
    if (this.#isClosed) return outcome;
    if (outcome === 'refused') this.#show({ kind: 'signed-out' });
    else {
      clearTimeout(this.#timer);
      const wait = outcome === 'done' ? renewEvery : retryAfter;
      this.#timer = setTimeout(() => void this.#renew(), wait);
    }
    return outcome;
  }

  #fail(problem: Problem): void {
    this.#show({ kind: 'problem', problem });
    clearTimeout(this.#timer);
    // The others need a person to look at them.
    if (problem !== 'unreachable') return;
    this.#timer = setTimeout(() => void this.open(), net.isOnline() ? retryAfter : 5000);
  }

  #show(phase: Phase): void {
    this.#phase = phase;
    this.#options.onChange();
  }

  #watch(): void {
    const contents = this.view.webContents;
    contents.on('enter-html-full-screen', () => {
      this.#isFullScreen = true;
      this.#options.onChange();
    });
    contents.on('leave-html-full-screen', () => {
      this.#isFullScreen = false;
      this.#options.onChange();
    });
    contents.on('did-navigate', (_event, url, status) => {
      if (url === 'about:blank') return;
      if (status >= 502 && status <= 504) this.#fail('unreachable');
      else this.#show({ kind: 'open' });
    });
    contents.on('did-fail-load', (_event, code, _text, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // stopped, as by a refused navigation
      this.#fail(code <= -200 && code > -300 ? 'insecure' : 'unreachable');
    });
    contents.on('render-process-gone', (_event, details) => {
      if (details.reason !== 'clean-exit' && !this.#isClosed) this.#fail('crashed');
    });
  }
}

/** A page that does not load says so in an event, which is where the tab learns of it. */
function load(contents: WebContents, address: string): void {
  contents.loadURL(address).catch(() => undefined);
}
