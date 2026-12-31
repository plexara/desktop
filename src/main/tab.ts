import { net, WebContentsView } from 'electron';
import type { Session, WebContents, WindowOpenHandlerResponse } from 'electron';

import type { Problem } from '../shared/shell.ts';
import { permitPage } from './confine.ts';
import { endPage, leavePage } from './page-end.ts';
import type { SignIn } from './sign-in.ts';
import type { System } from './systems.ts';

export type Phase =
  { kind: 'signed-out' | 'waiting' | 'loading' | 'open' } | { kind: 'problem'; problem: Problem };

export interface TabOptions {
  system: System;
  session: Session;
  signIn: SignIn;
  onChange: () => void;
  /** The tab has a new page. The one before it, if any, has ended or is about to. */
  onView: (view: WebContentsView, before: WebContentsView | undefined) => void;
  openOutside: (address: string) => void;
  openWindow: () => WindowOpenHandlerResponse;
}

const home = '/portal/';
const renewEvery = 10 * 60_000; // the cookie lasts 15 minutes
const retryAfter = 30_000;
/** A page that asks for a sign-in so soon after it got a cookie would ask for ever. */
const notAgainWithin = 60_000;
const maxWindows = 10;

/** What a page of a system runs with. The app has no use for `alert`, and it stops every tab. */
export const pagePreferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  disableDialogs: true,
} as const;

/** One system: its page, its sign-in, and what the app shows in its place while there is none. */
export class Tab {
  readonly signIn: SignIn;
  readonly #options: TabOptions;
  #view: WebContentsView | undefined;
  /** Kept beside the view, which has none any more when the page closed itself. */
  #contents: WebContents;
  readonly #windows = new Set<WebContents>();
  #phase: Phase = { kind: 'loading' };
  #timer: NodeJS.Timeout | undefined;
  /** Counts what the tab was told to do, so that something slow stops when it is out of date. */
  #turn = 0;
  /** When each page got a new cookie, to notice one that this does not help. */
  readonly #answeredAt = new WeakMap<WebContents, number>();
  /** Whether a page was asked for and has not come yet. */
  #isAwaited = false;
  /** Whether the page held anything since it was made. */
  #isUsed = false;
  /** Whether the pages are ending because the app is about to. No more may open then. */
  #isLeaving = false;
  /** Whether the pages are ending because the sign-in did. */
  #isDiscarding = false;
  /** Whether the page ended because of that. */
  #isAway = false;
  #signingOut: Promise<void> | undefined;
  #isFullScreen = false;
  #isClosed = false;

  constructor(options: TabOptions) {
    this.#options = options;
    this.signIn = options.signIn;
    this.#contents = this.#makePage();
  }

  /** The page of the system, for the window to show. */
  get view(): WebContentsView | undefined {
    return this.#view;
  }

  get contents(): WebContents {
    return this.#contents;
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
    if (this.#isClosed || this.#isAway) return;
    const turn = ++this.#turn;
    this.#isAwaited = false;
    if (!this.signIn.isSignedIn) {
      await this.#showSignedOut();
      return;
    }
    if (this.#phase.kind !== 'open') this.#show({ kind: 'loading' });
    const outcome = await this.#renew();
    if (turn !== this.#turn) return;
    if (outcome === 'done') {
      this.#isAwaited = true;
      this.#isUsed = true;
      load(this.#contents, this.#options.system.origin + path);
    } else if (outcome !== 'refused') this.#fail(outcome);
  }

  async reload(): Promise<void> {
    if (this.#isAwaited || this.#phase.kind === 'problem') await this.open();
    else if (this.#phase.kind === 'open' && !this.#isAway) this.#contents.reload();
  }

  /** Opens the browser for a sign-in. Only the person starts this. */
  startSignIn(): void {
    this.#turn += 1;
    this.#options.openOutside(this.signIn.start());
    this.#show({ kind: 'waiting' });
  }

  cancelSignIn(): void {
    this.signIn.cancel();
    this.#show({ kind: 'signed-out' });
  }

  async finishSignIn(code: string): Promise<void> {
    const turn = ++this.#turn;
    this.#show({ kind: 'loading' });
    const outcome = await this.signIn.finish(code);
    if (turn !== this.#turn) return;
    if (outcome === 'done') await this.open();
    else this.#fail('sign-in-failed');
  }

  signOut(): Promise<void> {
    this.#signingOut = this.#endSignIn();
    return this.#signingOut;
  }

  /** Waits for what the end of the app must not cut off. */
  async settle(): Promise<void> {
    await this.#signingOut;
    await this.signIn.settle();
  }

  async #endSignIn(): Promise<void> {
    this.#turn += 1;
    clearTimeout(this.#timer);
    this.#show({ kind: 'loading' });
    // The pages end first, so that none of them stores anything after the rest is deleted.
    await this.#discardPages();
    await this.signIn.end();
    const { session } = this.#options;
    await Promise.allSettled([session.clearData(), session.clearCodeCaches({})]);
    if (!this.#isClosed) this.#show({ kind: 'signed-out' });
  }

  /** Rules a second window of the system like the page of the tab, and ends it with the sign-in. */
  adopt(contents: WebContents): void {
    this.#windows.add(contents);
    contents.once('destroyed', () => this.#windows.delete(contents));
    this.#permit(contents);
    // It was allowed before the pages began to end, and comes after.
    if (this.#isEnding) void endPage(contents);
  }

  /** Ends the pages before the app does. A page with unsaved work asks, and the person may stay. */
  async leave(): Promise<boolean> {
    this.#isLeaving = true;
    let hasHung = false;
    for (const contents of [...this.#windows, this.#contents]) {
      this.#isAway = contents === this.#contents;
      // When one hangs, the others get less time, so that ten of them do not take a minute.
      const leaving = await leavePage(contents, hasHung ? 500 : 5000);
      hasHung ||= leaving === 'hung';
      if (leaving === 'stays') {
        this.#isAway = false;
        this.#isLeaving = false;
        return false;
      }
    }
    this.#turn += 1; // what was about to load has no page any more
    clearTimeout(this.#timer);
    return true;
  }

  /** Opens the page again when the app stays after all. */
  comeBack(): void {
    if (!this.#isAway) return;
    this.#isAway = false;
    this.#isLeaving = false;
    this.#contents = this.#makePage();
    void this.open();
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
    this.#turn += 1;
    clearTimeout(this.#timer);
    void Promise.all([this.#contents, ...this.#windows].map(endPage));
  }

  /** The portal asks for a sign-in when its cookie has ended. A new one usually settles it. */
  async #answerLogin(contents: WebContents, returnTo: string | null): Promise<void> {
    const isTab = contents === this.#contents;
    if (Date.now() - (this.#answeredAt.get(contents) ?? -Infinity) < notAgainWithin) {
      // A second window says nothing about the tab, and keeps what it shows.
      if (isTab) await this.#showSignedOut();
      return;
    }
    const path = this.#readPath(returnTo);
    if (isTab) await this.open(path);
    else if ((await this.#renew()) === 'done' && !contents.isDestroyed()) {
      load(contents, this.#options.system.origin + path);
    }
    this.#answeredAt.set(contents, Date.now());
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
    const turn = this.#turn;
    const outcome = await this.signIn.renew();
    // The person may have signed out in the meantime, or begun a new sign-in.
    if (turn !== this.#turn) return outcome;
    if (outcome === 'refused') await this.#showSignedOut();
    else this.#renewAfter(outcome === 'done' ? renewEvery : retryAfter);
    return outcome;
  }

  #renewAfter(wait: number): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#renew(), wait);
  }

  #fail(problem: Problem): void {
    this.#isAwaited = false;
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

  /** Nothing of a system stays behind the sign-in screen, and nothing goes on there. */
  async #showSignedOut(): Promise<void> {
    this.#turn += 1;
    clearTimeout(this.#timer);
    this.#show({ kind: 'signed-out' });
    await this.#discardPages();
  }

  async #discardPages(): Promise<void> {
    const pages = [...this.#windows];
    if (this.#isUsed && !this.#isClosed) {
      pages.push(this.#contents);
      this.#contents = this.#makePage();
    }
    this.#isDiscarding = true; // or a page opens another one while it ends
    await Promise.all(pages.map(endPage));
    this.#isDiscarding = false;
  }

  #makePage(): WebContents {
    const before = this.#view;
    const view = new WebContentsView({
      webPreferences: {
        ...pagePreferences,
        session: this.#options.session,
        backgroundThrottling: false,
      },
    });
    this.#view = view;
    this.#isUsed = false;
    this.#isAwaited = false;
    this.#isFullScreen = false;
    this.#permit(view.webContents);
    this.#watch(view.webContents);
    this.#options.onView(view, before);
    return view.webContents;
  }

  #permit(contents: WebContents): void {
    permitPage(contents, {
      origin: this.#options.system.origin,
      mayOpen: (url) => this.mayOpen(url, contents),
      openOutside: (address) => {
        // While the app opens the portal, nobody asked for the browser.
        if (contents !== this.#contents || !this.#isAwaited) this.#options.openOutside(address);
      },
      openWindow: () =>
        !this.#isEnding && this.#windows.size < maxWindows
          ? this.#options.openWindow()
          : { action: 'deny' },
    });
  }

  get #isEnding(): boolean {
    return this.#isLeaving || this.#isDiscarding || this.#isClosed;
  }

  #watch(contents: WebContents): void {
    /** Only the page that the tab has now says something about the tab. */
    const isCurrent = () => contents === this.#contents && !this.#isAway && !this.#isClosed;
    const fillScreen = (isFullScreen: boolean) => {
      if (!isCurrent()) return;
      this.#isFullScreen = isFullScreen;
      this.#options.onChange();
    };
    contents.on('enter-html-full-screen', () => {
      fillScreen(true);
    });
    contents.on('leave-html-full-screen', () => {
      fillScreen(false);
    });
    contents.on('did-navigate', (_event, _url, status) => {
      if (!isCurrent()) return;
      if (status >= 502 && status <= 504) {
        this.#fail('unreachable');
        return;
      }
      this.#isAwaited = false;
      // The timer of a problem would open the page again, over what the person does in it.
      if (this.#phase.kind === 'problem') this.#renewAfter(renewEvery);
      this.#show({ kind: 'open' });
    });
    contents.on('did-fail-load', (_event, code, _text, _url, isMainFrame) => {
      if (!isMainFrame || !isCurrent() || code === -3) return; // stopped, as by a link that went out
      this.#fail(code <= -200 && code > -300 ? 'insecure' : 'unreachable');
    });
    contents.on('did-stop-loading', () => {
      // No page and no failure: it was a download, or led somewhere else.
      if (this.#isAwaited && isCurrent()) this.#fail('unreachable');
    });
    contents.on('render-process-gone', (_event, details) => {
      // An empty page can share the process of the one before it, which is ended by force.
      const isCrash = details.reason !== 'clean-exit' && this.#isUsed;
      if (isCrash && isCurrent()) this.#fail('crashed');
    });
    contents.on('destroyed', () => {
      if (!isCurrent()) return;
      this.#contents = this.#makePage(); // the page closed itself
      this.#fail('crashed');
    });
  }
}

/** A page that does not load says so in an event, which is where the tab learns of it. */
function load(contents: WebContents, address: string): void {
  contents.loadURL(address).catch(() => undefined);
}
