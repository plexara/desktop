import { EventEmitter } from 'node:events';

import type { App, Session } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { confineEverything } from '../../src/main/confine.ts';
import { Tab } from '../../src/main/tab.ts';
import type { Outcome, SignIn } from '../../src/main/sign-in.ts';
import { portalChannels } from '../../src/shared/portal.ts';
import { FakeContents, net, resetElectron, WebContentsView } from './electron.ts';

vi.mock('electron', () => import('./electron.ts'));

const origin = 'https://data.example.com';
const minute = 60_000;

beforeEach(() => {
  resetElectron();
  vi.useFakeTimers();
});

function createTab(isSignedIn = true) {
  const signIn = {
    isSignedIn,
    start: vi.fn(() => `${origin}/portal/auth/desktop?state=1`),
    cancel: vi.fn(),
    finish: vi.fn(() => Promise.resolve<Outcome>('done')),
    renew: vi.fn(() => Promise.resolve<Outcome>('done')),
    end: vi.fn(() => Promise.resolve()),
    settle: vi.fn(() => Promise.resolve()),
  };
  const session = {
    clearData: vi.fn(() => Promise.resolve()),
    clearCodeCaches: vi.fn(() => Promise.resolve()),
  };
  const onView = vi.fn();
  const onChange = vi.fn();
  const openOutside = vi.fn();
  const alerts = { show: vi.fn(), clear: vi.fn() };
  const tab = new Tab({
    system: { id: 'a', origin, name: 'ACME' },
    session: session as unknown as Session,
    signIn: signIn as unknown as SignIn,
    alerts,
    onChange,
    onView,
    openOutside,
    openWindow: () => ({ action: 'allow' }),
  });
  const contents = tab.contents as unknown as FakeContents;
  const login = (query = '', page: unknown = contents) =>
    tab.mayOpen(new URL(`${origin}/portal/auth/login${query}`), page as Electron.WebContents);
  return { tab, signIn, session, alerts, onChange, onView, openOutside, contents, login };
}

/** Has the system refuse the next renewal, after which the sign-in is gone. */
function refuse(signIn: ReturnType<typeof createTab>['signIn']): void {
  signIn.renew.mockImplementationOnce(() => {
    signIn.isSignedIn = false;
    return Promise.resolve('refused');
  });
}

/** Lets what is waiting go on, without time passing. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('Tab', () => {
  it('makes a view with a sandbox and the storage of its system', () => {
    const { session } = createTab();
    expect(WebContentsView.all[0]?.options.webPreferences).toEqual({
      session,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      disableDialogs: true,
      focusOnNavigation: false,
      backgroundThrottling: false,
    });
  });

  it('opens the portal after a renewal', async () => {
    const { tab, signIn, contents, onChange } = createTab();
    expect(tab.phase).toEqual({ kind: 'loading' });
    tab.cancelSignIn();
    onChange.mockClear();
    const opening = tab.open();
    expect(tab.phase).toEqual({ kind: 'loading' });
    expect(contents.loadURL).not.toHaveBeenCalled();
    await opening;
    expect(signIn.renew).toHaveBeenCalledOnce();
    expect(contents.loadURL).toHaveBeenCalledExactlyOnceWith(`${origin}/portal/`);
    expect(tab.phase).toEqual({ kind: 'open' });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('hears from the event, not from the call, that a page did not load', async () => {
    const { tab, contents } = createTab();
    contents.loadURL.mockImplementationOnce(() => {
      contents.emit('did-fail-load', {}, -102, '', '', true);
      return Promise.reject(new Error('ERR_CONNECTION_REFUSED'));
    });
    await tab.open();
    await settle();
    expect(tab.phase).toEqual({ kind: 'problem', problem: 'unreachable' });
  });

  it('has the rules of its system on its page', async () => {
    const app = new EventEmitter();
    confineEverything(app as App);
    const { contents, openOutside } = createTab();
    app.emit('web-contents-created', {}, contents);
    const goes = (url: string) => {
      const event = { preventDefault: vi.fn(), url, isMainFrame: true };
      contents.emit('will-frame-navigate', event);
      return event.preventDefault.mock.calls.length === 0;
    };
    expect(goes(`${origin}/portal/a`)).toBe(true);
    expect(goes(`${origin}/portal/auth/login`)).toBe(false);
    expect(goes('https://example.com/')).toBe(false);
    expect(openOutside).toHaveBeenCalledExactlyOnceWith('https://example.com/');
    await settle();
  });

  it('asks nothing of a system without a sign-in', async () => {
    const { tab, signIn, contents } = createTab(false);
    await tab.open();
    expect(tab.phase).toEqual({ kind: 'signed-out' });
    expect(signIn.renew).not.toHaveBeenCalled();
    expect(contents.loadURL).not.toHaveBeenCalled();
  });

  it('renews every ten minutes, and sooner after one that failed', async () => {
    const { tab, signIn } = createTab();
    await tab.open();
    await vi.advanceTimersByTimeAsync(10 * minute - 1);
    expect(signIn.renew).toHaveBeenCalledTimes(1);
    signIn.renew.mockResolvedValueOnce('unreachable');
    await vi.advanceTimersByTimeAsync(1);
    expect(signIn.renew).toHaveBeenCalledTimes(2);
    expect(tab.phase).toEqual({ kind: 'open' }); // what is on the screen stays
    await vi.advanceTimersByTimeAsync(minute / 2);
    expect(signIn.renew).toHaveBeenCalledTimes(3);
    signIn.renew.mockResolvedValueOnce('refused');
    await vi.advanceTimersByTimeAsync(10 * minute);
    expect(tab.phase).toEqual({ kind: 'signed-out' });
    await vi.advanceTimersByTimeAsync(60 * minute);
    expect(signIn.renew).toHaveBeenCalledTimes(4);
  });

  it('renews in time also when the person goes from page to page', async () => {
    const { tab, signIn, contents } = createTab();
    await tab.open();
    await vi.advanceTimersByTimeAsync(9 * minute);
    contents.emit('did-navigate', {}, `${origin}/portal/a`, 200);
    await vi.advanceTimersByTimeAsync(minute);
    expect(signIn.renew).toHaveBeenCalledTimes(2);
  });

  it('goes back and forward, and tells the window only when that changes', async () => {
    const { tab, contents, onChange } = createTab();
    const { canGoBack, canGoForward, goBack, goForward } = contents.navigationHistory;
    const move = () => contents.emit('did-navigate-in-page', {}, `${origin}/portal/a`, true);
    await tab.open();
    expect(tab.moves).toEqual([]);
    canGoBack.mockReturnValue(true);
    onChange.mockClear();
    move();
    move();
    expect(tab.moves).toEqual(['back']);
    expect(onChange).toHaveBeenCalledOnce();
    canGoForward.mockReturnValue(true);
    contents.emit('did-frame-navigate', {}, `${origin}/portal/a`, 200, '', false, 1, 1);
    expect(tab.moves).toEqual(['back', 'forward']);
    tab.go('back');
    expect(goBack).toHaveBeenCalledOnce();
    expect(goForward).not.toHaveBeenCalled();
    tab.go('forward');
    expect(goForward).toHaveBeenCalledOnce();
    expect(goBack).toHaveBeenCalledOnce();
  });

  it('does not go back while something else opens, or from a screen of the app', async () => {
    const { tab, signIn, contents, onChange } = createTab();
    const { canGoBack, goBack } = contents.navigationHistory;
    canGoBack.mockReturnValue(true);
    await tab.open();
    expect(tab.moves).toEqual(['back']);
    contents.loadURL.mockResolvedValueOnce(undefined); // it takes its time
    await tab.open('/portal/inbox');
    tab.go('back');
    signIn.renew.mockResolvedValueOnce('unreachable');
    await tab.open();
    expect(tab.phase.kind).toBe('problem');
    expect(tab.moves).toEqual([]);
    tab.go('back');
    expect(goBack).not.toHaveBeenCalled();
    onChange.mockClear();
    contents.emit('did-navigate-in-page', {}, `${origin}/portal/a`, true);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('says why it cannot open, and tries again by itself', async () => {
    const { tab, signIn } = createTab();
    signIn.renew.mockResolvedValue('unreachable');
    await tab.open();
    expect(tab.phase).toEqual({ kind: 'problem', problem: 'unreachable' });
    await vi.advanceTimersByTimeAsync(minute / 2 - 1);
    expect(signIn.renew).toHaveBeenCalledTimes(1);
    net.isOnline.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signIn.renew).toHaveBeenCalledTimes(2);
    signIn.renew.mockResolvedValue('done');
    await vi.advanceTimersByTimeAsync(5000);
    expect(tab.phase).toEqual({ kind: 'open' });
    net.isOnline.mockReturnValue(true);
  });

  it('does not try a certificate again by itself', async () => {
    const { tab, signIn } = createTab();
    signIn.renew.mockResolvedValue('insecure');
    await tab.open();
    expect(tab.phase).toEqual({ kind: 'problem', problem: 'insecure' });
    await vi.advanceTimersByTimeAsync(60 * minute);
    expect(signIn.renew).toHaveBeenCalledOnce();
  });

  it('shows the sign-in screen when the system refuses', async () => {
    const { tab, signIn, contents } = createTab();
    signIn.renew.mockResolvedValue('refused');
    await tab.open();
    expect(tab.phase).toEqual({ kind: 'signed-out' });
    await vi.advanceTimersByTimeAsync(60 * minute);
    expect(tab.phase).toEqual({ kind: 'signed-out' });
    expect(WebContentsView.all).toHaveLength(1); // the page held nothing that has to go
    expect(contents.loadURL).not.toHaveBeenCalled();
  });

  it('signs in with the browser', async () => {
    const { tab, signIn, openOutside } = createTab(false);
    tab.startSignIn();
    expect(openOutside).toHaveBeenCalledExactlyOnceWith(`${origin}/portal/auth/desktop?state=1`);
    expect(tab.phase).toEqual({ kind: 'waiting' });
    tab.cancelSignIn();
    expect(signIn.cancel).toHaveBeenCalledOnce();
    expect(tab.phase).toEqual({ kind: 'signed-out' });

    signIn.isSignedIn = true;
    const finishing = tab.finishSignIn('code');
    expect(tab.phase).toEqual({ kind: 'loading' });
    await finishing;
    expect(signIn.finish).toHaveBeenCalledExactlyOnceWith('code');
    expect(tab.phase).toEqual({ kind: 'open' });
    signIn.finish.mockResolvedValue('refused');
    await tab.finishSignIn('code');
    expect(tab.phase).toEqual({ kind: 'problem', problem: 'sign-in-failed' });
  });

  it('signs out, and leaves nothing of its pages', async () => {
    const { tab, signIn, session, contents, onView } = createTab();
    await tab.open();
    const second = new FakeContents();
    second.isUnsaved = true;
    tab.adopt(second as unknown as Electron.WebContents);
    session.clearData.mockImplementationOnce(() => {
      expect(contents.isDestroyed() && second.isDestroyed()).toBe(true); // or they store more
      return Promise.reject(new Error('EIO'));
    });
    expect(tab.mayOpen(new URL(`${origin}/portal/auth/logout`), tab.contents)).toBe(false);
    expect(contents.isDestroyed()).toBe(false); // not while its event is being answered
    expect(tab.phase).toEqual({ kind: 'loading' });
    await settle();
    expect(signIn.end).toHaveBeenCalledOnce();
    expect(session.clearData).toHaveBeenCalledOnce();
    expect(session.clearCodeCaches).toHaveBeenCalledOnce();
    expect(tab.phase).toEqual({ kind: 'signed-out' });
    const [before, after] = WebContentsView.all;
    expect(onView).toHaveBeenLastCalledWith(after, before);
    expect(tab.view).toBe(after);
    await vi.advanceTimersByTimeAsync(60 * minute);
    expect(signIn.renew).toHaveBeenCalledOnce();
    await tab.signOut(); // the new page holds nothing, so it stays
    expect(WebContentsView.all).toHaveLength(2);
  });

  describe('while a renewal is running', () => {
    /** A tab whose renewal waits for `finish`. */
    async function startRenewal(start: (tab: Tab) => Promise<void>) {
      const made = createTab();
      await made.tab.open();
      let finish: (outcome: Outcome) => void = () => undefined;
      const renewal = new Promise<Outcome>((resolve) => (finish = resolve));
      made.signIn.renew.mockReturnValueOnce(renewal);
      made.signIn.end.mockImplementation(async () => {
        await renewal; // they run one after the other
      });
      void start(made.tab);
      return { ...made, finish };
    }
    const ways = {
      wakes: (tab: Tab) => tab.wake(),
      opens: (tab: Tab) => tab.open(),
    };

    it.each(['wakes', 'opens'] as const)('stays signed out when the tab %s', async (way) => {
      const { tab, signIn, finish } = await startRenewal(ways[way]);
      const leaving = tab.signOut();
      await settle();
      finish('done');
      await settle();
      await leaving;
      await vi.advanceTimersByTimeAsync(60 * minute);
      expect(tab.phase).toEqual({ kind: 'signed-out' });
      expect((tab.contents as unknown as FakeContents).url).toBe('');
      expect(signIn.renew).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['wakes', 'refused'],
      ['wakes', 'done'],
      ['opens', 'refused'],
      ['opens', 'done'],
      ['opens', 'unreachable'],
    ] as const)('leaves a new sign-in alone when the tab %s: %s', async (way, outcome) => {
      const { tab, signIn, finish, contents } = await startRenewal(ways[way]);
      tab.startSignIn();
      finish(outcome);
      await vi.advanceTimersByTimeAsync(60 * minute);
      expect(tab.phase).toEqual({ kind: 'waiting' });
      expect(signIn.renew).toHaveBeenCalledTimes(2);
      expect(contents.loadURL).toHaveBeenCalledOnce();
    });
  });

  it('stops an older try to open when a newer one begins', async () => {
    const { tab, signIn, contents } = createTab();
    let finish: (outcome: Outcome) => void = () => undefined;
    signIn.renew.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const first = tab.open('/portal/a');
    await tab.open('/portal/b');
    finish('unreachable');
    await first;
    expect(contents.loadURL).toHaveBeenCalledExactlyOnceWith(`${origin}/portal/b`);
    expect(tab.phase).toEqual({ kind: 'open' });
  });

  it('opens the browser for a link in the page, but not while the portal is opened', async () => {
    const app = new EventEmitter();
    confineEverything(app as App);
    const { tab, contents, openOutside } = createTab();
    const second = new FakeContents();
    for (const page of [contents, second]) app.emit('web-contents-created', {}, page);
    tab.adopt(second as unknown as Electron.WebContents);
    const follow = (page: FakeContents) => {
      const event = { preventDefault: vi.fn(), url: 'https://example.com/', isMainFrame: true };
      page.emit('will-frame-navigate', event);
      return openOutside.mock.calls.length;
    };
    expect(follow(contents)).toBe(1);
    contents.loadURL.mockImplementationOnce(() => Promise.resolve());
    await tab.open();
    expect(follow(contents)).toBe(1);
    expect(follow(second)).toBe(2);
    contents.emit('did-fail-load', {}, -105, '', '', true);
    expect(follow(contents)).toBe(3);
  });

  it('says once why it cannot open', async () => {
    const { tab, contents, onChange } = createTab();
    contents.loadURL.mockImplementationOnce(() => Promise.resolve());
    await tab.open();
    onChange.mockClear();
    contents.emit('did-fail-load', {}, -200, '', '', true);
    contents.emit('did-stop-loading');
    expect(tab.phase).toEqual({ kind: 'problem', problem: 'insecure' });
    expect(onChange).toHaveBeenCalledOnce();
  });

  it('leaves a sign-in that ends late', async () => {
    const { tab, signIn } = createTab();
    let finish: (outcome: Outcome) => void = () => undefined;
    signIn.finish.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const finishing = tab.finishSignIn('code');
    tab.startSignIn();
    finish('refused');
    await finishing;
    expect(tab.phase).toEqual({ kind: 'waiting' });
  });

  it('ends the pages when the system refuses', async () => {
    const { tab, signIn, contents } = createTab();
    await tab.open();
    const second = new FakeContents();
    tab.adopt(second as unknown as Electron.WebContents);
    signIn.renew.mockResolvedValueOnce('refused');
    const waking = tab.wake();
    await settle();
    await waking;
    expect([contents.isDestroyed(), second.isDestroyed()]).toEqual([true, true]);
    const next = tab.contents as unknown as FakeContents;
    next.emit('render-process-gone', {}, { reason: 'killed' }); // the process they shared
    // What the old page still says is not about the tab any more.
    contents.emit('did-navigate', {}, `${origin}/portal/`, 200);
    contents.emit('did-fail-load', {}, -105, '', '', true);
    contents.emit('did-stop-loading');
    contents.emit('render-process-gone', {}, { reason: 'crashed' });
    contents.emit('enter-html-full-screen');
    expect(tab.phase).toEqual({ kind: 'signed-out' });
    expect(tab.isFullScreen).toBe(false);
  });

  it('makes a new page when the page closed itself', async () => {
    const { tab, contents } = createTab();
    await tab.open();
    contents.emit('enter-html-full-screen');
    contents.close();
    expect(tab.phase).toEqual({ kind: 'problem', problem: 'crashed' });
    expect(tab.isFullScreen).toBe(false);
    expect(tab.contents).not.toBe(contents);
    await tab.reload();
    expect(tab.phase).toEqual({ kind: 'open' });
    expect((tab.contents as unknown as FakeContents).url).toBe(`${origin}/portal/`);
  });

  it('ends a window that was allowed before its pages end, and comes after', async () => {
    const adopt = (tab: Tab) => {
      const late = new FakeContents();
      tab.adopt(late as unknown as Electron.WebContents);
      return late;
    };
    const { tab, session } = createTab();
    await tab.open();
    const leaving = tab.signOut();
    const during = adopt(tab);
    await settle();
    await leaving;
    expect(during.isDestroyed()).toBe(true);
    expect(session.clearData).toHaveBeenCalledOnce();
    expect(adopt(tab).isDestroyed()).toBe(false);
    await tab.leave();
    const afterLeave = adopt(tab);
    afterLeave.isUnsaved = true; // it is not asked, or the app would stay without its pages
    await settle();
    expect(afterLeave.isDestroyed()).toBe(true);
    const closed = createTab().tab;
    closed.close();
    const afterClose = adopt(closed);
    await settle();
    expect(afterClose.isDestroyed()).toBe(true);
  });

  it('waits for a sign-out that the portal began', async () => {
    const { tab, session, signIn } = createTab();
    await tab.settle();
    expect(signIn.settle).toHaveBeenCalledOnce();
    let clear: () => void = () => undefined;
    session.clearData.mockReturnValueOnce(new Promise((resolve) => (clear = resolve)));
    tab.mayOpen(new URL(`${origin}/portal/auth/logout`), tab.contents);
    const settled = vi.fn();
    void tab.settle().then(settled);
    await settle();
    expect(settled).not.toHaveBeenCalled();
    clear();
    await settle();
    expect(settled).toHaveBeenCalledOnce();
  });

  it('does nothing with a page that ended with the app', async () => {
    const { tab, signIn, contents } = createTab();
    await tab.open();
    expect(await tab.leave()).toBe(true);
    await tab.open();
    await tab.reload();
    await vi.advanceTimersByTimeAsync(60 * minute);
    expect(signIn.renew).toHaveBeenCalledOnce();
    expect(contents.reload).not.toHaveBeenCalled();
  });

  it('opens no window while its pages end', async () => {
    const app = new EventEmitter();
    confineEverything(app as App);
    const { tab, contents } = createTab();
    app.emit('web-contents-created', {}, contents);
    const open = contents.setWindowOpenHandler.mock.lastCall?.[0] as (details: object) => object;
    await tab.open();
    const leaving = tab.signOut();
    expect(open({ url: `${origin}/portal/` })).toEqual({ action: 'deny' });
    await settle();
    await leaving;
    app.emit('web-contents-created', {}, tab.contents);
    const next = tab.contents as unknown as FakeContents;
    const openNext = next.setWindowOpenHandler.mock.lastCall?.[0] as (details: object) => object;
    expect(openNext({ url: `${origin}/portal/` })).toEqual({ action: 'allow' });
    tab.close();
    expect(openNext({ url: `${origin}/portal/` })).toEqual({ action: 'deny' });
  });

  it('opens no window for a page that asks for its end again and again', async () => {
    const app = new EventEmitter();
    confineEverything(app as App);
    const { tab, signIn, contents, alerts } = createTab();
    app.emit('web-contents-created', {}, contents);
    await tab.open();
    const second = new FakeContents();
    app.emit('web-contents-created', {}, second);
    tab.adopt(second as unknown as Electron.WebContents);
    void second.loadURL(`${origin}/portal/`);
    const openFrom = (page: FakeContents) =>
      (page.setWindowOpenHandler.mock.lastCall?.[0] as (details: object) => object)({
        url: `${origin}/portal/`,
      });
    const end = (page: FakeContents) =>
      tab.mayOpen(new URL(`${origin}/portal/auth/logout`), page as unknown as Electron.WebContents);
    expect(end(second)).toBe(false);
    expect(end(second)).toBe(false); // now one of the two has nothing left to wait for
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(second.isDestroyed()).toBe(false);
    expect(openFrom(second)).toEqual({ action: 'deny' });
    expect(openFrom(contents)).toEqual({ action: 'deny' });
    second.say(portalChannels.unread, 7);
    second.say(portalChannels.alert, { id: '1', title: 'Ana', body: '', path: '/portal/' });
    expect(tab.unread).toBe(0);
    expect(alerts.show).not.toHaveBeenCalled();
    expect(end(contents)).toBe(false); // the one before, which says nothing about the tab now
    await settle();
    expect(signIn.end).toHaveBeenCalledTimes(2);
    expect(tab.phase).toEqual({ kind: 'signed-out' });
  });

  it('opens nothing while the sign-in ends, and says once that it has', async () => {
    const { tab, signIn, session } = createTab();
    await tab.open();
    const clearing = Promise.withResolvers<undefined>();
    session.clearData.mockReturnValueOnce(clearing.promise);
    const first = tab.signOut();
    await tab.openPath('/portal/x'); // a notification that was clicked just before
    await settle();
    const next = tab.contents as unknown as FakeContents;
    expect(next.loadURL).not.toHaveBeenCalled();
    expect(signIn.renew).toHaveBeenCalledOnce();
    await tab.signOut();
    expect(tab.phase).toEqual({ kind: 'loading' }); // the first one still deletes
    clearing.resolve(undefined);
    await first;
    expect(tab.phase).toEqual({ kind: 'signed-out' });
    await tab.open();
    expect((tab.contents as unknown as FakeContents).loadURL).toHaveBeenCalledOnce();
  });

  it('does not wait long for many pages that hang', async () => {
    const { tab } = createTab();
    await tab.open();
    for (let count = 0; count < 10; count += 1) {
      const window = new FakeContents();
      window.close.mockReturnValueOnce(undefined);
      tab.adopt(window as unknown as Electron.WebContents);
    }
    const answer = vi.fn();
    void tab.leave().then(answer);
    await vi.advanceTimersByTimeAsync(5000 + 9 * 500);
    expect(answer).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('gives a system ten second windows at most', async () => {
    const app = new EventEmitter();
    confineEverything(app as App);
    const { tab, contents } = createTab();
    app.emit('web-contents-created', {}, contents);
    const open = contents.setWindowOpenHandler.mock.lastCall?.[0] as (details: object) => object;
    const wanted = { url: `${origin}/portal/`, disposition: 'new-window' };
    const windows = Array.from({ length: 10 }, () => new FakeContents());
    for (const window of windows) {
      expect(open(wanted)).toEqual({ action: 'allow' });
      tab.adopt(window as unknown as Electron.WebContents);
    }
    expect(open(wanted)).toEqual({ action: 'deny' });
    windows[0]?.close();
    expect(open(wanted)).toEqual({ action: 'allow' });
    contents.isUnsaved = true;
    contents.once('will-prevent-unload', () => {
      expect(open(wanted)).toEqual({ action: 'deny' }); // the app is ending
    });
    expect(await tab.leave()).toBe(false);
    expect(open(wanted)).toEqual({ action: 'allow' }); // it stayed after all
    tab.close();
    await settle();
    expect(windows.every((window) => window.isDestroyed())).toBe(true);
  });

  describe('a link that asks for a new tab', () => {
    function start() {
      const app = new EventEmitter();
      confineEverything(app as App);
      const made = createTab();
      const follow = (contents: FakeContents, path: string) => {
        const open = contents.setWindowOpenHandler.mock.lastCall?.[0] as (it: object) => object;
        const answer = open({ url: origin + path, disposition: 'foreground-tab' });
        expect(answer).toEqual({ action: 'deny' });
      };
      const addWindow = () => {
        const second = new FakeContents();
        app.emit('web-contents-created', {}, second);
        made.tab.adopt(second as unknown as Electron.WebContents);
        return second;
      };
      app.emit('web-contents-created', {}, made.contents);
      return { ...made, follow, addWindow };
    }

    const assign = (path: string) => `location.assign("${origin}${path}")`;

    it('opens in the page that has it, which goes there itself', async () => {
      const { tab, contents, follow, addWindow } = start();
      await tab.open();
      const second = addWindow();
      contents.loadURL.mockClear();
      follow(contents, '/portal/resources/1?a="b#c');
      expect(contents.runInPage).toHaveBeenCalledExactlyOnceWith(
        assign('/portal/resources/1?a=%22b#c'),
      );
      expect(second.runInPage).not.toHaveBeenCalled();
      follow(second, '/portal/resources/2');
      expect(second.runInPage).toHaveBeenCalledExactlyOnceWith(assign('/portal/resources/2'));
      expect(contents.runInPage).toHaveBeenCalledOnce();
      expect(contents.loadURL).not.toHaveBeenCalled(); // it would count as a click
      expect(second.loadURL).not.toHaveBeenCalled();
    });

    it('does not take the place of what is about to open', async () => {
      const { tab, contents, follow } = start();
      contents.loadURL.mockResolvedValueOnce(undefined); // it takes its time
      await tab.open('/portal/inbox');
      follow(contents, '/portal/a');
      expect(contents.runInPage).not.toHaveBeenCalled();
    });

    it('has ten at most that the page did not begin', async () => {
      const { tab, contents, follow } = start();
      await tab.open();
      const waiting = Array.from({ length: 10 }, () => Promise.withResolvers<undefined>());
      for (const { promise } of waiting) {
        contents.runInPage.mockReturnValueOnce(promise);
        follow(contents, '/portal/a');
      }
      follow(contents, '/portal/b');
      expect(contents.runInPage).toHaveBeenCalledTimes(10);
      waiting[0]?.reject(new Error('the frame is gone'));
      await settle();
      contents.runInPage.mockReturnValueOnce(new Promise(() => undefined));
      follow(contents, '/portal/b');
      expect(contents.runInPage).toHaveBeenCalledTimes(11);
      follow(contents, '/portal/c');
      expect(contents.runInPage).toHaveBeenCalledTimes(11);
      contents.emit('did-navigate', {}, `${origin}/portal/a`, 200); // after a crash
      follow(contents, '/portal/c');
      expect(contents.runInPage).toHaveBeenLastCalledWith(assign('/portal/c'));
    });

    it('opens nothing while the pages end, or in one that was replaced', async () => {
      const { tab, contents, follow, addWindow } = start();
      await tab.open();
      const second = addWindow();
      contents.isUnsaved = true;
      contents.once('will-prevent-unload', () => {
        follow(contents, '/portal/a');
      });
      second.isUnsaved = true;
      second.once('will-prevent-unload', (event: Event) => {
        follow(second, '/portal/a');
        event.preventDefault();
      });
      expect(await tab.leave()).toBe(false);
      const leaving = tab.signOut();
      await vi.advanceTimersByTimeAsync(10_000); // the page that has unsaved work is given time
      await leaving;
      follow(contents, '/portal/a');
      follow(second, '/portal/a');
      expect(contents.runInPage).not.toHaveBeenCalled();
      expect(second.runInPage).not.toHaveBeenCalled();
    });
  });

  it('lets a page ask before the app ends, and opens it again when the app stays', async () => {
    const { tab, contents, signIn } = createTab();
    await tab.open();
    contents.isUnsaved = true;
    expect(await tab.leave()).toBe(false);
    expect(tab.contents).toBe(contents);
    tab.comeBack(); // it never went
    contents.once('will-prevent-unload', (event: Event) => {
      event.preventDefault();
    });
    expect(await tab.leave()).toBe(true);
    expect(tab.phase).toEqual({ kind: 'open' }); // it did not crash
    expect(signIn.renew).toHaveBeenCalledOnce();
    tab.comeBack();
    await settle();
    expect((tab.contents as unknown as FakeContents).url).toBe(`${origin}/portal/`);
    expect(WebContentsView.all).toHaveLength(2);

    const second = new FakeContents();
    second.isUnsaved = true;
    tab.adopt(second as unknown as Electron.WebContents);
    expect(await tab.leave()).toBe(false);
    expect(tab.contents.isDestroyed()).toBe(false);
    second.isUnsaved = false;
    second.close.mockReturnValueOnce(undefined); // it hangs
    const leaving = tab.leave();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await leaving).toBe(true);
    expect(await tab.leave()).toBe(true);
  });

  it('loads nothing into a page that ended with the app', async () => {
    const { tab, signIn } = createTab();
    await tab.open();
    let finish: (outcome: Outcome) => void = () => undefined;
    signIn.renew.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const opening = tab.open();
    expect(await tab.leave()).toBe(true);
    finish('done');
    await expect(opening).resolves.toBeUndefined();
  });

  it('says that a system does not answer when it leads somewhere else', async () => {
    const app = new EventEmitter();
    confineEverything(app as App);
    const { tab, contents, openOutside } = createTab();
    app.emit('web-contents-created', {}, contents);
    contents.loadURL.mockImplementationOnce(() => Promise.resolve());
    await tab.open();
    expect(tab.phase).toEqual({ kind: 'loading' });
    const url = 'https://login.example.com/';
    contents.emit('will-redirect', { preventDefault: vi.fn(), url, isMainFrame: true });
    expect(openOutside).not.toHaveBeenCalled(); // nobody asked for it
    contents.emit('did-fail-load', {}, -3, '', '', true);
    expect(tab.phase).toEqual({ kind: 'loading' });
    contents.emit('did-stop-loading');
    expect(tab.phase).toEqual({ kind: 'problem', problem: 'unreachable' });
    await tab.reload();
    expect(tab.phase).toEqual({ kind: 'open' });
  });

  it('opens the portal again when the person does not want to wait', async () => {
    const { tab, contents } = createTab();
    contents.loadURL.mockImplementationOnce(() => Promise.resolve());
    await tab.open();
    await tab.reload();
    expect(contents.loadURL).toHaveBeenCalledTimes(2);
    expect(tab.phase).toEqual({ kind: 'open' });
  });

  it('does not open a page again over one that came after all', async () => {
    const { tab, signIn, contents } = createTab();
    await tab.open();
    contents.emit('did-fail-load', {}, -105, '', '', true);
    contents.emit('did-navigate', {}, `${origin}/portal/a`, 200);
    expect(tab.phase).toEqual({ kind: 'open' });
    await vi.advanceTimersByTimeAsync(10 * minute - 1);
    expect(signIn.renew).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(signIn.renew).toHaveBeenCalledTimes(2);
    expect(contents.loadURL).toHaveBeenCalledOnce();
  });

  it.each([
    ['?return_to=%2Fportal%2Fassets%3Fa%3D1%23b', '/portal/assets?a=1#b'],
    ['', '/portal/'],
    ['?return_to=https%3A%2F%2Fexample.com%2Fportal%2F', '/portal/'],
    ['?return_to=%2F%2Fexample.com%2Fportal%2F', '/portal/'],
    ['?return_to=%2Fapi%2Fv1', '/portal/'],
    ['?return_to=%2Fportal%2F..%2Fapi', '/portal/'],
    ['?return_to=%2Fportal%2Fauth%2Flogout', '/portal/'],
    ['?return_to=http%3A%2F%2F%5B', '/portal/'],
  ])('answers the sign-in page %s with a new cookie and %s', async (query, path) => {
    const { signIn, contents, login } = createTab();
    expect(login(query)).toBe(false);
    await settle();
    expect(signIn.renew).toHaveBeenCalledOnce();
    expect(contents.loadURL).toHaveBeenCalledExactlyOnceWith(origin + path);
  });

  it('does not go around in circles when a new cookie does not help', async () => {
    const { tab, signIn, login } = createTab();
    signIn.renew.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15_000)); // a slow system counts too
      return 'done';
    });
    login();
    await vi.advanceTimersByTimeAsync(15_000 + minute - 1);
    login();
    await settle();
    expect(signIn.renew).toHaveBeenCalledTimes(1);
    expect(tab.phase).toEqual({ kind: 'signed-out' });
  });

  it('answers a page again when its cookie had time to end', async () => {
    const { tab, signIn, login } = createTab();
    login();
    await settle();
    await vi.advanceTimersByTimeAsync(minute);
    login();
    await settle();
    expect(signIn.renew).toHaveBeenCalledTimes(2);
    expect(tab.phase).toEqual({ kind: 'open' });
  });

  it('answers a second window in that window', async () => {
    const { tab, signIn, contents, login } = createTab();
    const adopt = (contents: FakeContents) => {
      tab.adopt(contents as unknown as Electron.WebContents);
      return contents;
    };
    const second = adopt(new FakeContents());
    login(); // the tab asked just before, which is not about the second window
    await settle();
    expect(login('?return_to=%2Fportal%2Fb', second)).toBe(false);
    await settle();
    expect(second.loadURL).toHaveBeenCalledExactlyOnceWith(`${origin}/portal/b`);
    expect(contents.loadURL).toHaveBeenCalledOnce();
    signIn.renew.mockResolvedValue('unreachable');
    const third = adopt(new FakeContents());
    login('', third);
    await settle();
    expect(third.loadURL).not.toHaveBeenCalled();
    login('', second); // again so soon: it stays as it is, and so does the tab
    await settle();
    expect(second.loadURL).toHaveBeenCalledOnce();
    expect(tab.phase).toEqual({ kind: 'open' });
    signIn.renew.mockResolvedValue('done');
    const fourth = adopt(new FakeContents());
    login('', fourth);
    fourth.close();
    await settle();
    expect(fourth.loadURL).not.toHaveBeenCalled();
  });

  it.each(['/portal/%61uth/', '/portal//auth/', '/portal/auth%2f'])(
    'knows the sign-in pages also as %s',
    async (path) => {
      const { tab, signIn } = createTab();
      expect(tab.mayOpen(new URL(`${path}login`, origin), tab.contents)).toBe(false);
      expect(signIn.renew).toHaveBeenCalledOnce();
      expect(tab.mayOpen(new URL(`${path}logout`, origin), tab.contents)).toBe(false);
      await settle();
      expect(signIn.end).toHaveBeenCalledOnce();
    },
  );

  it('lets the other pages of the system open', () => {
    const { tab } = createTab();
    for (const path of ['/portal/', '/portal/auth/login/x', '/']) {
      expect(tab.mayOpen(new URL(path, origin), tab.contents)).toBe(true);
    }
  });

  it('follows what the page does', async () => {
    const { tab, contents } = createTab();
    await tab.open();
    const problem = (name: string) => ({ kind: 'problem', problem: name });
    for (const status of [502, 503, 504]) {
      contents.emit('did-navigate', {}, `${origin}/portal/`, 200);
      contents.emit('did-navigate', {}, `${origin}/portal/`, status);
      expect(tab.phase).toEqual(problem('unreachable'));
    }
    for (const status of [200, 404, 501, 505]) {
      contents.emit('did-navigate', {}, `${origin}/portal/`, status);
      expect(tab.phase).toEqual({ kind: 'open' });
    }
    contents.emit('did-fail-load', {}, -3, '', '', true);
    contents.emit('did-stop-loading');
    contents.emit('did-fail-load', {}, -105, '', '', false);
    contents.emit('render-process-gone', {}, { reason: 'clean-exit' });
    expect(tab.phase).toEqual({ kind: 'open' });
    for (const [code, name] of [
      [-105, 'unreachable'],
      [-200, 'insecure'],
      [-299, 'insecure'],
      [-199, 'unreachable'],
      [-300, 'unreachable'],
    ] as const) {
      contents.emit('did-fail-load', {}, code, '', '', true);
      expect(tab.phase, String(code)).toEqual(problem(name));
    }
    contents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(tab.phase).toEqual(problem('crashed'));
    await vi.advanceTimersByTimeAsync(60 * minute);
    expect(tab.phase).toEqual(problem('crashed')); // until the person reloads it
  });

  it('keeps the page in sight while it is opened again', async () => {
    const { tab, onChange } = createTab();
    await tab.open();
    onChange.mockClear();
    const opening = tab.open();
    expect(tab.phase).toEqual({ kind: 'open' });
    expect(onChange).not.toHaveBeenCalled();
    await opening;
  });

  it('does not renew after it is closed, also when a renewal was running', async () => {
    const { tab, signIn } = createTab();
    await tab.open();
    const waking = tab.wake();
    tab.close();
    await waking;
    await vi.advanceTimersByTimeAsync(60 * minute);
    expect(signIn.renew).toHaveBeenCalledTimes(2);
  });

  it('renews once for each period, however often it was asked', async () => {
    const { tab, signIn } = createTab();
    await tab.open();
    await Promise.all([tab.wake(), tab.wake(), tab.wake()]);
    signIn.renew.mockClear();
    await vi.advanceTimersByTimeAsync(10 * minute);
    expect(signIn.renew).toHaveBeenCalledOnce();
  });

  it('knows when the page fills the screen', () => {
    const { tab, contents, onChange } = createTab();
    expect(tab.isFullScreen).toBe(false);
    contents.emit('enter-html-full-screen');
    expect(tab.isFullScreen).toBe(true);
    contents.emit('leave-html-full-screen');
    expect(tab.isFullScreen).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('reloads the page that is open, and tries again when there is none', async () => {
    const { tab, signIn, contents } = createTab();
    await tab.reload();
    expect(signIn.renew).not.toHaveBeenCalled();
    signIn.renew.mockResolvedValueOnce('unreachable');
    await tab.open();
    await tab.reload();
    expect(tab.phase).toEqual({ kind: 'open' });
    expect(contents.reload).not.toHaveBeenCalled();
    await tab.reload();
    expect(contents.reload).toHaveBeenCalledOnce();
    expect(signIn.renew).toHaveBeenCalledTimes(2);
  });

  it('renews or tries again when the computer wakes up', async () => {
    const { tab, signIn, contents } = createTab();
    signIn.renew.mockResolvedValueOnce('unreachable');
    await tab.open();
    await tab.wake();
    expect(tab.phase).toEqual({ kind: 'open' });
    await tab.wake();
    expect(signIn.renew).toHaveBeenCalledTimes(3);
    expect(contents.loadURL).toHaveBeenCalledOnce();
    tab.startSignIn();
    await tab.wake();
    expect(signIn.renew).toHaveBeenCalledTimes(3);
  });

  it('asks anew after sleep, in which the clock can stand still', async () => {
    const { tab, signIn, contents } = createTab();
    await tab.open();
    const renewal = Promise.withResolvers<Outcome>();
    signIn.renew.mockReturnValue(renewal.promise);
    void tab.wake();
    const answer = contents.ask(portalChannels.renew);
    renewal.resolve('unreachable');
    expect(await answer).toBe(false);
  });

  it('opens again after a fault in the middle of a sign-out', async () => {
    const { tab, onChange, contents } = createTab();
    await tab.open();
    onChange.mockImplementationOnce(() => {
      throw new Error('a fault');
    });
    await expect(tab.signOut()).rejects.toThrow('a fault');
    contents.loadURL.mockClear();
    await tab.open();
    expect(contents.loadURL).toHaveBeenCalledOnce();
  });

  it('does nothing more after it is closed', async () => {
    const { tab, signIn, contents, onChange } = createTab();
    await tab.open();
    tab.close();
    await settle();
    expect(contents.close).toHaveBeenCalledOnce();
    onChange.mockClear();
    contents.loadURL.mockClear();
    await tab.open();
    contents.emit('render-process-gone', {}, { reason: 'killed' });
    await vi.advanceTimersByTimeAsync(60 * minute);
    expect(contents.loadURL).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(signIn.renew).toHaveBeenCalledOnce();
  });
});

describe('what the page of a portal asks', () => {
  const alert = { id: '1', title: 'Ana', body: 'Hello', path: '/portal/inbox' };

  /** A tab that shows the portal, with a second window. */
  async function openTab() {
    const made = createTab();
    await made.tab.open();
    const second = new FakeContents();
    made.tab.adopt(second as unknown as Electron.WebContents);
    void second.loadURL(`${origin}/portal/b`);
    second.loadURL.mockClear();
    made.contents.loadURL.mockClear();
    made.signIn.renew.mockClear();
    made.onChange.mockClear();
    made.alerts.clear.mockClear();
    return { ...made, second };
  }

  it('counts what the page of the tab says, and not a second window', async () => {
    const { tab, contents, second, onChange } = await openTab();
    expect(tab.unread).toBe(0);
    contents.say(portalChannels.unread, 3);
    expect(tab.unread).toBe(3);
    contents.say(portalChannels.unread, 3);
    expect(onChange).toHaveBeenCalledOnce();
    second.say(portalChannels.unread, 0); // as it does while it begins
    expect(tab.unread).toBe(3);
  });

  it('shows a notification', async () => {
    const { contents, second, alerts } = await openTab();
    contents.say(portalChannels.alert, alert);
    second.say(portalChannels.alert, { ...alert, id: '2' });
    expect(alerts.show.mock.calls).toEqual([[alert], [{ ...alert, id: '2' }]]);
  });

  it.each(['signs out', 'is refused', 'is removed'] as const)(
    'counts and shows nothing any more when it %s',
    async (way) => {
      const { tab, contents, second, signIn, alerts } = await openTab();
      contents.say(portalChannels.unread, 3);
      contents.isUnsaved = true;
      let whileEnding: number[] = [];
      second.close.mockImplementationOnce(() => {
        for (const page of [contents, second]) {
          page.say(portalChannels.unread, 5); // the last word of a page
          page.say(portalChannels.alert, alert);
        }
        whileEnding = [tab.unread, alerts.show.mock.calls.length];
        second.emit('destroyed');
      });
      signIn.renew.mockResolvedValueOnce('refused');
      const ending = {
        'signs out': () => tab.signOut(),
        'is refused': () => tab.wake(),
        'is removed': () => {
          tab.close();
          return settle();
        },
      };
      await Promise.all([ending[way](), settle()]);
      expect(whileEnding).toEqual([way === 'is removed' ? 3 : 0, 0]);
      expect(alerts.clear).toHaveBeenCalledOnce();
      contents.say(portalChannels.unread, 7); // one that has ended is not heard
      expect(tab.unread).toBe(way === 'is removed' ? 3 : 0);
    },
  );

  it('takes the notifications away with the app', async () => {
    const { tab, contents, alerts } = await openTab();
    contents.isUnsaved = true;
    expect(await tab.leave()).toBe(false);
    expect(alerts.clear).not.toHaveBeenCalled(); // the person stays, and so do they
    contents.isUnsaved = false;
    expect(await tab.leave()).toBe(true);
    expect(alerts.clear).toHaveBeenCalledOnce();
  });

  it('hands the path of a notification to the page that takes it', async () => {
    const { tab, contents } = await openTab();
    contents.say(portalChannels.listen);
    await tab.openPath('/portal/inbox');
    expect(contents.send).toHaveBeenCalledExactlyOnceWith(portalChannels.open, '/portal/inbox');
    expect(contents.loadURL).not.toHaveBeenCalled();
  });

  it('opens the path itself when no page takes it', async () => {
    const { tab, contents, second, signIn } = await openTab();
    second.say(portalChannels.listen); // it opens in the tab
    await tab.openPath('/portal/a');
    expect(contents.loadURL).toHaveBeenLastCalledWith(`${origin}/portal/a`);
    contents.say(portalChannels.listen);
    contents.emit('did-navigate', {}, `${origin}/portal/`, 200); // the page before took it
    await tab.openPath('/portal/b');
    expect(contents.loadURL).toHaveBeenLastCalledWith(`${origin}/portal/b`);
    contents.say(portalChannels.listen);
    contents.emit('render-process-gone', {}, { reason: 'crashed' });
    await tab.openPath('/portal/c');
    expect(contents.loadURL).toHaveBeenLastCalledWith(`${origin}/portal/c`);
    contents.say(portalChannels.listen);
    contents.close();
    await tab.openPath('/portal/d');
    const next = tab.contents as unknown as FakeContents;
    expect(next.loadURL).toHaveBeenLastCalledWith(`${origin}/portal/d`);
    expect(contents.send).not.toHaveBeenCalled();
    expect(signIn.renew).toHaveBeenCalledTimes(4);
  });

  it('opens nothing in a tab that has ended', async () => {
    for (const way of ['with the app', 'alone']) {
      const { tab, contents, signIn } = await openTab();
      contents.say(portalChannels.listen);
      if (way === 'alone') tab.close();
      else await tab.leave();
      await tab.openPath('/portal/a');
      expect(contents.send).not.toHaveBeenCalled();
      expect(signIn.renew).not.toHaveBeenCalled();
    }
  });

  it('gets a new cookie, and asks the system once for many who ask', async () => {
    const { contents, second, signIn } = await openTab();
    await vi.advanceTimersByTimeAsync(9999);
    expect(await contents.ask(portalChannels.renew)).toBe(true); // the one of the start
    expect(signIn.renew).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await contents.ask(portalChannels.renew)).toBe(true);
    expect(await second.ask(portalChannels.renew)).toBe(true);
    expect(signIn.renew).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10 * minute - 1);
    expect(signIn.renew).toHaveBeenCalledOnce(); // the timer began again
    await vi.advanceTimersByTimeAsync(1);
    expect(signIn.renew).toHaveBeenCalledTimes(2);
  });

  it('asks the system when there was no renewal yet', async () => {
    const { tab, signIn } = createTab();
    const second = new FakeContents();
    tab.adopt(second as unknown as Electron.WebContents);
    void second.loadURL(`${origin}/portal/`);
    expect(await second.ask(portalChannels.renew)).toBe(true);
    expect(signIn.renew).toHaveBeenCalledOnce();
  });

  it('says no when there is no new cookie, and shows the sign-in when it is refused', async () => {
    const { tab, contents, signIn } = await openTab();
    await vi.advanceTimersByTimeAsync(minute);
    signIn.renew.mockResolvedValueOnce('unreachable');
    expect(await contents.ask(portalChannels.renew)).toBe(false);
    expect(tab.phase).toEqual({ kind: 'open' });
    signIn.renew.mockClear();
    await vi.advanceTimersByTimeAsync(999);
    for (let count = 0; count < 50; count += 1) {
      expect(await contents.ask(portalChannels.renew)).toBe(false);
    }
    expect(signIn.renew).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    refuse(signIn);
    const answer = contents.ask(portalChannels.renew);
    await settle();
    expect(await answer).toBe(false);
    expect(tab.phase).toEqual({ kind: 'signed-out' });
  });

  it('tries to open a page again also after a second window had its cookie renewed', async () => {
    const { tab, contents, second } = await openTab();
    contents.emit('did-fail-load', {}, -105, '', '', true);
    await vi.advanceTimersByTimeAsync(minute / 2 - 10);
    expect(await second.ask(portalChannels.renew)).toBe(true);
    expect(tab.phase).toEqual({ kind: 'problem', problem: 'unreachable' });
    await vi.advanceTimersByTimeAsync(10);
    expect(tab.phase).toEqual({ kind: 'open' });
  });

  it('signs in without the browser when it can, and comes back to the same page', async () => {
    const { tab, contents, signIn, openOutside } = await openTab();
    contents.url = `${origin}/portal/assets?a=1#b`;
    contents.say(portalChannels.signIn, true);
    await settle();
    expect(signIn.renew).toHaveBeenCalledOnce();
    expect(contents.loadURL).toHaveBeenCalledExactlyOnceWith(`${origin}/portal/assets?a=1#b`);
    expect(tab.phase).toEqual({ kind: 'open' });
    expect(openOutside).not.toHaveBeenCalled();
  });

  it.each([
    ['the person pressed something', true, 'waiting', 1],
    ['the page wants it by itself', false, 'signed-out', 0],
  ] as const)('opens the browser only when %s', async (_case, isPressed, kind, count) => {
    for (const place of ['contents', 'second'] as const) {
      const made = await openTab();
      refuse(made.signIn);
      made[place].say(portalChannels.signIn, isPressed);
      await settle();
      expect(made.tab.phase).toEqual({ kind });
      expect(made.openOutside).toHaveBeenCalledTimes(count);
    }
  });

  it('opens no browser when the system does not answer', async () => {
    const { tab, contents, signIn, openOutside } = await openTab();
    signIn.renew.mockResolvedValue('unreachable');
    contents.say(portalChannels.signIn, true);
    await settle();
    expect(tab.phase).toEqual({ kind: 'problem', problem: 'unreachable' });
    // The page behind the message goes on asking. The person is still signed in.
    contents.say(portalChannels.signIn, false);
    await settle();
    expect(tab.phase).toEqual({ kind: 'problem', problem: 'unreachable' });
    expect(signIn.renew).toHaveBeenCalledOnce();
    expect(openOutside).not.toHaveBeenCalled();
  });

  it('opens the browser once when the person is faster than the end of the page', async () => {
    const { tab, contents, signIn, openOutside } = await openTab();
    contents.close.mockImplementation(() => undefined); // it hangs
    refuse(signIn);
    contents.say(portalChannels.signIn, true);
    await settle();
    expect(tab.phase).toEqual({ kind: 'signed-out' });
    tab.startSignIn();
    await vi.advanceTimersByTimeAsync(minute);
    expect(openOutside).toHaveBeenCalledOnce();
    expect(tab.phase).toEqual({ kind: 'waiting' });
  });

  it('opens no browser while the sign-in is still good', async () => {
    const { tab, contents, openOutside } = await openTab();
    contents.say(portalChannels.signIn, true);
    await settle();
    await vi.advanceTimersByTimeAsync(minute / 2);
    contents.say(portalChannels.signIn, true); // the new cookie did not help
    await settle();
    expect(tab.phase).toEqual({ kind: 'signed-out' });
    expect(openOutside).not.toHaveBeenCalled();
  });
});

describe('the path that is to open', () => {
  /** A tab whose page takes the paths of notifications. */
  async function openTab() {
    const made = createTab();
    await made.tab.open();
    made.contents.say(portalChannels.listen);
    made.contents.loadURL.mockClear();
    return made;
  }

  /** Has the next renewal wait, and gives what ends it. */
  function holdRenewal({ signIn }: ReturnType<typeof createTab>) {
    let finish: (outcome: Outcome) => void = () => undefined;
    const renewal = new Promise<Outcome>((resolve) => (finish = resolve));
    signIn.renew.mockReturnValueOnce(renewal).mockReturnValueOnce(renewal);
    return async (outcome: Outcome) => {
      finish(outcome);
      await settle();
      signIn.renew.mockReset().mockResolvedValue('done');
    };
  }

  it('is kept while the system does not answer', async () => {
    const { tab, contents, signIn } = await openTab();
    contents.emit('did-fail-load', {}, -105, '', '', true);
    signIn.renew.mockResolvedValueOnce('unreachable');
    await tab.openPath('/portal/inbox?item=7');
    contents.loadURL.mockImplementationOnce(() => {
      contents.emit('did-fail-load', {}, -105, '', '', true);
      return Promise.resolve();
    });
    await vi.advanceTimersByTimeAsync(minute);
    expect(contents.loadURL.mock.calls).toEqual([
      [`${origin}/portal/inbox?item=7`],
      [`${origin}/portal/inbox?item=7`],
    ]);
    expect(tab.phase).toEqual({ kind: 'open' });
    contents.emit('did-fail-load', {}, -105, '', '', true);
    await tab.open(); // it has been open, so this one begins at the start
    expect(contents.loadURL).toHaveBeenLastCalledWith(`${origin}/portal/`);
  });

  it('is kept over a page that a server on the way answers with', async () => {
    const { tab, contents } = await openTab();
    contents.emit('did-navigate', {}, `${origin}/portal/`, 502);
    contents.loadURL.mockImplementationOnce((url) => {
      contents.emit('did-navigate', {}, url, 502);
      return Promise.resolve();
    });
    await tab.openPath('/portal/a');
    await tab.reload();
    expect(contents.loadURL.mock.calls).toEqual([[`${origin}/portal/a`], [`${origin}/portal/a`]]);
  });

  it('is kept over a sign-in, and not over a sign-out', async () => {
    const { tab, signIn } = await openTab();
    const page = () => tab.contents as unknown as FakeContents;
    page().emit('did-fail-load', {}, -105, '', '', true);
    refuse(signIn);
    await Promise.all([tab.openPath('/portal/a'), settle()]);
    expect(tab.phase).toEqual({ kind: 'signed-out' });
    signIn.isSignedIn = true;
    await tab.finishSignIn('code');
    expect(page().loadURL).toHaveBeenLastCalledWith(`${origin}/portal/a`);
    page().emit('did-fail-load', {}, -105, '', '', true);
    signIn.renew.mockResolvedValueOnce('unreachable');
    await tab.openPath('/portal/b');
    await Promise.all([tab.signOut(), settle()]);
    await tab.finishSignIn('code');
    expect(page().loadURL).toHaveBeenLastCalledWith(`${origin}/portal/`);
  });

  it.each(['before', 'after'] as const)(
    'is not lost when it is clicked %s a page asks for a sign-in',
    async (when) => {
      const made = await openTab();
      const { tab, contents } = made;
      const click = () => void tab.openPath('/portal/inbox?item=7');
      const ask = () => {
        contents.say(portalChannels.signIn, false);
      };
      contents.emit('did-navigate', {}, `${origin}/portal/assets`, 200);
      const finish = holdRenewal(made);
      if (when === 'before') click();
      else ask();
      await settle();
      contents.emit('did-navigate', {}, `${origin}/portal/assets/1`, 200); // it goes on meanwhile
      contents.say(portalChannels.listen);
      if (when === 'before') ask();
      else click();
      await settle();
      await finish('done');
      expect(contents.send).not.toHaveBeenCalled();
      expect(contents.loadURL).toHaveBeenCalledExactlyOnceWith(`${origin}/portal/inbox?item=7`);
      contents.say(portalChannels.listen);
      await tab.openPath('/portal/b'); // now there is a page that stays
      expect(contents.send).toHaveBeenCalledExactlyOnceWith(portalChannels.open, '/portal/b');
    },
  );

  it('is forgotten when the page comes by itself after a problem', async () => {
    const { tab, contents, signIn } = await openTab();
    contents.emit('did-fail-load', {}, -105, '', '', true);
    signIn.renew.mockResolvedValueOnce('unreachable');
    await tab.openPath('/portal/a');
    contents.emit('did-navigate', {}, `${origin}/portal/`, 200);
    contents.say(portalChannels.listen);
    await tab.openPath('/portal/b');
    expect(contents.send).toHaveBeenCalledExactlyOnceWith(portalChannels.open, '/portal/b');
  });

  it('is given up when the person keeps what is not saved in the page', async () => {
    const { tab, contents } = await openTab();
    contents.emit('did-navigate', {}, `${origin}/portal/a`, 200); // it does not take the path itself
    const second = new FakeContents();
    contents.loadURL.mockImplementation(() => Promise.resolve());
    await tab.openPath('/portal/b');
    tab.stay(second as unknown as Electron.WebContents); // says nothing about the tab
    contents.emit('did-stop-loading');
    expect(tab.phase).toEqual({ kind: 'problem', problem: 'unreachable' });
    tab.stay(tab.contents); // nothing was about to open
    expect(tab.phase).toEqual({ kind: 'problem', problem: 'unreachable' });
    await tab.open();
    expect(tab.phase).toEqual({ kind: 'loading' });
    tab.stay(tab.contents);
    contents.emit('did-stop-loading');
    expect(tab.phase).toEqual({ kind: 'open' });
    contents.say(portalChannels.listen);
    await tab.openPath('/portal/c');
    expect(contents.send).toHaveBeenCalledExactlyOnceWith(portalChannels.open, '/portal/c');
  });

  it('is loaded anew when it differs from the page only after its #', async () => {
    const made = await openTab();
    const { tab, contents } = made;
    contents.emit('did-navigate', {}, `${origin}/portal/a`, 200);
    const finish = holdRenewal(made);
    void tab.openPath('/portal/a#a');
    contents.emit('did-navigate-in-page', {}, `${origin}/portal/a#a`, true); // before it is loaded
    expect(contents.reload).not.toHaveBeenCalled();
    await finish('done');
    const stay = (url: string) => {
      contents.emit('did-navigate-in-page', {}, url, false); // a frame
      contents.emit('did-navigate-in-page', {}, `${origin}/portal/a#other`, true); // the page itself
      expect(contents.reload).not.toHaveBeenCalled();
      contents.emit('did-navigate-in-page', {}, url, true);
      return Promise.resolve();
    };
    contents.loadURL.mockImplementationOnce(stay);
    await tab.openPath('/portal/a#b');
    expect(contents.reload).toHaveBeenCalledOnce();
    contents.emit('did-navigate', {}, `${origin}/portal/a#b`, 200);
    contents.emit('did-stop-loading');
    expect(tab.phase).toEqual({ kind: 'open' });
    contents.emit('did-navigate-in-page', {}, `${origin}/portal/a#b`, true); // a link in the page
    expect(contents.reload).toHaveBeenCalledOnce();
  });
});
