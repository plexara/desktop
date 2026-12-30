import { EventEmitter } from 'node:events';

import type { App, Session } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { confineEverything } from '../../src/main/confine.ts';
import { Tab } from '../../src/main/tab.ts';
import type { Outcome, SignIn } from '../../src/main/sign-in.ts';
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
  const tab = new Tab({
    system: { id: 'a', origin, name: 'ACME' },
    session: session as unknown as Session,
    signIn: signIn as unknown as SignIn,
    onChange,
    onView,
    openOutside,
    openWindow: () => ({ action: 'allow' }),
  });
  const contents = tab.contents as unknown as FakeContents;
  const login = (query = '', page: unknown = contents) =>
    tab.mayOpen(new URL(`${origin}/portal/auth/login${query}`), page as Electron.WebContents);
  return { tab, signIn, session, onChange, onView, openOutside, contents, login };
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
    const windows = Array.from({ length: 10 }, () => new FakeContents());
    for (const window of windows) {
      expect(open({ url: `${origin}/portal/` })).toEqual({ action: 'allow' });
      tab.adopt(window as unknown as Electron.WebContents);
    }
    expect(open({ url: `${origin}/portal/` })).toEqual({ action: 'deny' });
    windows[0]?.close();
    expect(open({ url: `${origin}/portal/` })).toEqual({ action: 'allow' });
    contents.isUnsaved = true;
    contents.once('will-prevent-unload', () => {
      expect(open({ url: `${origin}/portal/` })).toEqual({ action: 'deny' }); // the app is ending
    });
    expect(await tab.leave()).toBe(false);
    expect(open({ url: `${origin}/portal/` })).toEqual({ action: 'allow' }); // it stayed after all
    tab.close();
    await settle();
    expect(windows.every((window) => window.isDestroyed())).toBe(true);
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
    const second = new FakeContents();
    login(); // the tab asked just before, which is not about the second window
    await settle();
    expect(login('?return_to=%2Fportal%2Fb', second)).toBe(false);
    await settle();
    expect(second.loadURL).toHaveBeenCalledExactlyOnceWith(`${origin}/portal/b`);
    expect(contents.loadURL).toHaveBeenCalledOnce();
    signIn.renew.mockResolvedValue('unreachable');
    const third = new FakeContents();
    login('', third);
    await settle();
    expect(third.loadURL).not.toHaveBeenCalled();
    login('', second); // again so soon: it stays as it is, and so does the tab
    await settle();
    expect(second.loadURL).toHaveBeenCalledOnce();
    expect(tab.phase).toEqual({ kind: 'open' });
    signIn.renew.mockResolvedValue('done');
    const fourth = new FakeContents();
    login('', fourth);
    fourth.close();
    await settle();
    expect(fourth.loadURL).not.toHaveBeenCalled();
  });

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
