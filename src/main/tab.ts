import { net, WebContentsView } from 'electron';
import type { Session, WebContents, WindowOpenHandlerResponse } from 'electron';

import { portalChannels, portalHome, readPath } from '../shared/portal.ts';
import type { Move, Problem } from '../shared/shell.ts';
import type { Alerts } from './alerts.ts';
import { permitPage } from './confine.ts';
import { endPage, leavePage } from './page-end.ts';
import { hearPortal, readPortalPath } from './portal-messages.ts';
import type { SignIn } from './sign-in.ts';
import type { System } from './systems.ts';

export type Phase =
  { kind: 'signed-out' | 'waiting' | 'loading' | 'open' } | { kind: 'problem'; problem: Problem };

export interface TabOptions {
  system: System;
  session: Session;
  signIn: SignIn;
  alerts: Pick<Alerts, 'show' | 'clear'>;
  onChange: () => void;
  /** The tab has a new page. The one before it, if any, has ended or is about to. */
  onView: (view: WebContentsView, before: WebContentsView | undefined) => void;
  openOutside: (address: string) => void;
  openWindow: () => WindowOpenHandlerResponse;
}

const renewEvery = 10 * 60_000; // the cookie lasts 15 minutes
const retryAfter = 30_000;
/** A page that asks for a sign-in so soon after it got a cookie would ask for ever. */
const notAgainWithin = 60_000;
/** What was on its way during a renewal is refused after it, and gets the answer of that one. */
const stillNew = 10_000;
/** The network may be back a moment later, and a page that hears no takes itself for signed out. */
const stillFailed = 1000;
const maxWindows = 10;
/** A page that is busy can ask for more without end. */
const maxLinks = 10;

/** What a page of a system runs with. The app has no use for `alert`, and it stops every tab. */
export const pagePreferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  disableDialogs: true,
  // One that is out of sight would take the keyboard. The shell gives it to the one in sight.
  focusOnNavigation: false,
} as const;

/** One system: its page, its sign-in, and what the app shows in its place while there is none. */
export class Tab {
  readonly signIn: SignIn;
  readonly #options: TabOptions;
  #view: WebContentsView | undefined;
  /** Kept beside the view, which has none any more when the page closed itself. */
  #contents: WebContents;
  readonly #windows = new Set<WebContents>();
  /** How many links each page was told to follow and has not begun to. */
  readonly #links = new WeakMap<WebContents, { count: number }>();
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
  /** How many times pages are ending at the moment because the sign-in did. A page can ask again. */
  #discards = 0;
  /** How many sign-outs have not ended. Nothing opens meanwhile, or it would store something. */
  #signOuts = 0;
  /** Whether the page ended because of that. */
  #isAway = false;
  #signingOut: Promise<void> | undefined;
  #isFullScreen = false;
  #isClosed = false;
  /** What the page counts, for the tab and the icon of the app. */
  #unread = 0;
  /** Where the page can go, as the window shows it. */
  #moves: readonly Move[] = [];
  /** Whether the page that is open takes the paths of notifications. */
  #isListening = false;
  #lastRenewal = { at: -Infinity, isDone: false };
  /** The path that is to open. It stays until a page has loaded, also over a failure or a sign-in. */
  #wanted: string | undefined;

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

  get unread(): number {
    return this.#unread;
  }

  get moves(): readonly Move[] {
    return this.#moves;
  }

  /** Goes to the page that the person had open before, or back from there. */
  go(move: Move): void {
    if (this.#mayMove) goThrough(this.#contents, move);
  }

  /**
   * Opens what a notification is about. The portal does it itself when it can, and keeps what the
   * person has open there.
   */
  async openPath(path: string): Promise<void> {
    if (this.#isShut) return;
    // A page that is about to be replaced would take the path with it.
    const isStaying = this.#phase.kind === 'open' && this.#wanted === undefined;
    if (isStaying && this.#isListening) this.#contents.send(portalChannels.open, path);
    else await this.open(path);
  }

  /** Opens the portal with a new cookie, or shows why it cannot. */
  async open(path: string = this.#wanted ?? portalHome): Promise<void> {
    if (this.#isShut) return;
    const turn = ++this.#turn;
    this.#isAwaited = false;
    this.#wanted = path;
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

  /** The person keeps what is not saved in the page, so nothing opens in its place. */
  stay(contents: WebContents): void {
    if (contents !== this.#contents || !this.#isAwaited) return;
    this.#isAwaited = false;
    this.#wanted = undefined;
    this.#show({ kind: 'open' });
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
    this.#signOuts += 1;
    // The pages end first, so that none of them stores anything after the rest is deleted.
    try {
      await this.#discardPages({ kind: 'loading' });
      this.#wanted = undefined; // whoever signs in next begins at the start
      await this.signIn.end();
      const { session } = this.#options;
      await Promise.allSettled([session.clearData(), session.clearCodeCaches({})]);
    } finally {
      this.#signOuts -= 1; // also after a fault, or the tab opens nothing any more
    }
    if (this.#signOuts > 0) return; // the last one says that it is done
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
    this.#options.alerts.clear(); // a click would open the app and nothing in it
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
    // The clock can stand still during sleep, and the cookie has ended all the same.
    this.#lastRenewal = { at: -Infinity, isDone: false };
    if (this.#phase.kind === 'open') await this.#renew();
    else if (this.#phase.kind === 'problem') await this.open();
  }

  /**
   * Opens a link that asks for a new tab where it is. Back returns to the page that has it. The page
   * goes there itself, under the rules of every link. `loadURL` would also have it take the person
   * for active, and it could fill the screen without a click.
   */
  #openLink(url: URL, contents: WebContents): void {
    const isFree = contents === this.#contents ? this.#mayMove : !this.#isEnding;
    const links = this.#links.get(contents) ?? { count: 0 };
    if (!isFree || !this.#has(contents) || links.count >= maxLinks) return;
    this.#links.set(contents, links);
    links.count += 1;
    contents.mainFrame
      .executeJavaScript(`location.assign(${JSON.stringify(url.href)})`)
      .catch(() => undefined) // the page ended first
      .finally(() => (links.count -= 1));
  }

  /** Decides on a page of the system that is about to open. The sign-in pages do not. */
  mayOpen(url: URL, contents: WebContents): boolean {
    if (!this.#has(contents)) return false; // it is ending
    const path = readPath(url.pathname);
    if (path === '/portal/auth/login') {
      void this.#answerLogin(contents, url.searchParams.get('return_to'));
      return false;
    }
    if (path === '/portal/auth/logout') {
      void this.signOut();
      return false;
    }
    return true;
  }

  /** The window is gone, and with it what filled the screen. Nobody tells the page. */
  leaveScreen(): void {
    this.#isFullScreen = false;
  }

  close(): void {
    this.#isClosed = true;
    this.#turn += 1;
    clearTimeout(this.#timer);
    this.#options.alerts.clear();
    void Promise.all([this.#contents, ...this.#windows].map(endPage));
  }

  /** The portal asks for a sign-in when its cookie has ended. A new one usually settles it. */
  async #answerLogin(contents: WebContents, returnTo: string | null): Promise<void> {
    const isTab = contents === this.#contents;
    if (isTab && this.#phase.kind === 'problem') return; // it opens again when the problem is over
    if (Date.now() - (this.#answeredAt.get(contents) ?? -Infinity) < notAgainWithin) {
      // A second window says nothing about the tab, and keeps what it shows.
      if (isTab) await this.#showSignedOut();
      return;
    }
    const path = readPortalPath(returnTo ?? '', this.#options.system.origin) ?? portalHome;
    if (isTab) await this.open(this.#wanted ?? path);
    else await this.#openInWindow(contents, path);
    this.#answeredAt.set(contents, Date.now());
  }

  async #openInWindow(contents: WebContents, path: string): Promise<void> {
    if ((await this.#renew()) !== 'done' || contents.isDestroyed()) return;
    load(contents, this.#options.system.origin + path);
  }

  /** A page asks for the sign-in. The browser is for when the system has refused the one there was. */
  async #answerSignIn(contents: WebContents, isPressed: boolean): Promise<void> {
    await this.#answerLogin(contents, contents.getURL());
    const isRefused = this.#phase.kind === 'signed-out' && !this.signIn.isSignedIn;
    if (isPressed && isRefused) this.startSignIn();
  }

  /** For a page whose cookie has ended. It learns whether there is a new one, and nothing more. */
  async #renewForPage(): Promise<boolean> {
    const { at, isDone } = this.#lastRenewal;
    if (performance.now() - at < (isDone ? stillNew : stillFailed)) return isDone;
    return (await this.#renew()) === 'done';
  }

  async #renew() {
    // The timer of a problem opens the page again. A second window that renews must not stop it.
    if (this.#phase.kind !== 'problem') clearTimeout(this.#timer);
    const turn = this.#turn;
    const outcome = await this.signIn.renew();
    this.#lastRenewal = { at: performance.now(), isDone: outcome === 'done' };
    // The person may have signed out in the meantime, or begun a new sign-in.
    if (turn !== this.#turn) return outcome;
    if (outcome === 'refused') await this.#showSignedOut();
    else if (this.#phase.kind !== 'problem') {
      this.#renewAfter(outcome === 'done' ? renewEvery : retryAfter);
    }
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
    this.#moves = phase.kind === 'open' ? findMoves(this.#contents) : [];
    this.#options.onChange();
  }

  /** Nothing of a system stays behind the sign-in screen, and nothing goes on there. */
  async #showSignedOut(): Promise<void> {
    await this.#discardPages({ kind: 'signed-out' });
  }

  async #discardPages(phase: Phase): Promise<void> {
    this.#turn += 1;
    clearTimeout(this.#timer);
    this.#unread = 0;
    this.#options.alerts.clear();
    this.#show(phase);
    const pages = [...this.#windows];
    if (this.#isUsed && !this.#isClosed) {
      pages.push(this.#contents);
      this.#contents = this.#makePage();
    }
    this.#discards += 1; // or a page opens another one while it ends
    await Promise.all(pages.map(endPage)).finally(() => (this.#discards -= 1));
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
    // A page that crashed never says that it began.
    contents.on('did-navigate', () => this.#links.delete(contents));
    permitPage(contents, {
      origin: this.#options.system.origin,
      mayOpen: (url) => this.mayOpen(url, contents),
      openOutside: (address) => {
        // While the app opens the portal, nobody asked for the browser.
        if (contents !== this.#contents || !this.#isAwaited) this.#options.openOutside(address);
      },
      openLink: (url) => {
        this.#openLink(url, contents);
      },
      openWindow: () =>
        this.#has(contents) && !this.#isEnding && this.#windows.size < maxWindows
          ? this.#options.openWindow()
          : { action: 'deny' },
    });
    hearPortal(contents, {
      origin: this.#options.system.origin,
      isCurrent: () => this.#has(contents) && this.#discards === 0 && !this.#isClosed,
      renewSession: () => this.#renewForPage(),
      signIn: (isPressed) => void this.#answerSignIn(contents, isPressed),
      setUnread: (count) => {
        // A second window counts the same, and nothing while it begins.
        if (contents !== this.#contents || count === this.#unread) return;
        this.#unread = count;
        this.#options.onChange();
      },
      notify: (alert) => {
        this.#options.alerts.show(alert);
      },
      listen: () => {
        // A notification opens in the tab, so a second window has nothing to take.
        if (contents === this.#contents) this.#isListening = true;
      },
    });
  }

  /** Whether the page can go elsewhere. Something that is about to open would lose its place. */
  get #mayMove(): boolean {
    return this.#phase.kind === 'open' && !this.#isAwaited && !this.#isShut && !this.#isEnding;
  }

  /** Whether the tab opens nothing, for the moment or ever. */
  get #isShut(): boolean {
    return this.#isClosed || this.#isAway || this.#signOuts > 0;
  }

  get #isEnding(): boolean {
    return this.#isLeaving || this.#discards > 0 || this.#isClosed;
  }

  /** Whether it is the page of the tab or a second window. One that is replaced is neither. */
  #has(contents: WebContents): boolean {
    return contents === this.#contents || this.#windows.has(contents);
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
      this.#isListening = false; // the page before did
      if (status >= 502 && status <= 504) {
        this.#fail('unreachable');
        return;
      }
      // While a renewal runs for the path that is to open, another page may still come.
      if (this.#isAwaited || this.#phase.kind === 'problem') this.#wanted = undefined;
      this.#isAwaited = false;
      // The timer of a problem would open the page again, over what the person does in it.
      if (this.#phase.kind === 'problem') this.#renewAfter(renewEvery);
      this.#show({ kind: 'open' });
    });
    /** A page that writes to its address all the time changes nothing in the window. */
    const updateMoves = () => {
      if (!isCurrent() || this.#phase.kind !== 'open') return;
      if (String(findMoves(contents)) !== String(this.#moves)) this.#show(this.#phase);
    };
    contents.on('did-frame-navigate', updateMoves); // a report in a frame shares the history
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      updateMoves();
      if (!isMainFrame || !this.#isAwaited || !isCurrent()) return;
      // The address differs from the one before only after its `#`, so the page there stayed.
      if (url === this.#options.system.origin + (this.#wanted ?? '')) contents.reload();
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

function findMoves(contents: WebContents): Move[] {
  if (contents.isDestroyed()) return [];
  const { navigationHistory } = contents;
  return [
    ...(navigationHistory.canGoBack() ? (['back'] as const) : []),
    ...(navigationHistory.canGoForward() ? (['forward'] as const) : []),
  ];
}

/** It asks about unsaved work like every other way out of a page. */
export function goThrough({ navigationHistory }: WebContents, move: Move): void {
  if (move === 'back') navigationHistory.goBack();
  else navigationHistory.goForward();
}

/** A page that does not load says so in an event, which is where the tab learns of it. */
function load(contents: WebContents, address: string): void {
  contents.loadURL(address).catch(() => undefined);
}
