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
  };
  const session = { clearStorageData: vi.fn(() => Promise.resolve()) };
  const onChange = vi.fn();
  const openOutside = vi.fn();
  const tab = new Tab({
    system: { id: 'a', origin, name: 'ACME' },
    session: session as unknown as Session,
    signIn: signIn as unknown as SignIn,
    onChange,
    openOutside,
    openWindow: () => ({ action: 'deny' }),
  });
  const contents = tab.view.webContents as unknown as FakeContents;
  const login = (query = '', page: unknown = contents) =>
    tab.mayOpen(new URL(`${origin}/portal/auth/login${query}`), page as Electron.WebContents);
  return { tab, signIn, session, onChange, openOutside, contents, login };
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

  it('signs out, and leaves nothing of the page', async () => {
    const { tab, signIn, session, contents } = createTab();
    await tab.open();
    expect(tab.mayOpen(new URL(`${origin}/portal/auth/logout`), tab.view.webContents)).toBe(false);
    expect(tab.phase).toEqual({ kind: 'loading' });
    await settle();
    expect(signIn.end).toHaveBeenCalledOnce();
    expect(session.clearStorageData).toHaveBeenCalledOnce();
    expect(contents.url).toBe('about:blank');
    expect(tab.phase).toEqual({ kind: 'signed-out' });
    await vi.advanceTimersByTimeAsync(60 * minute);
    expect(signIn.renew).toHaveBeenCalledOnce();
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
    login();
    await settle();
    await vi.advanceTimersByTimeAsync(9999);
    login();
    await settle();
    expect(signIn.renew).toHaveBeenCalledTimes(1);
    expect(tab.phase).toEqual({ kind: 'signed-out' });
    await vi.advanceTimersByTimeAsync(10_000);
    login();
    await settle();
    expect(tab.phase).toEqual({ kind: 'open' });
  });

  it('answers a second window in that window', async () => {
    const { signIn, contents, login } = createTab();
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
  });

  it('lets the other pages of the system open', () => {
    const { tab } = createTab();
    for (const path of ['/portal/', '/portal/auth/login/x', '/']) {
      expect(tab.mayOpen(new URL(path, origin), tab.view.webContents)).toBe(true);
    }
  });

  it('follows what the page does', async () => {
    const { tab, contents } = createTab();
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
    contents.emit('did-navigate', {}, 'about:blank', 502);
    contents.emit('did-fail-load', {}, -3, '', '', true);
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
    expect(contents.close).toHaveBeenCalledOnce();
    onChange.mockClear();
    contents.loadURL.mockClear();
    signIn.renew.mockResolvedValueOnce('refused').mockResolvedValueOnce('done');
    await tab.open();
    await tab.open();
    signIn.finish.mockResolvedValue('refused');
    await tab.finishSignIn('code');
    await tab.signOut();
    contents.emit('render-process-gone', {}, { reason: 'killed' });
    await vi.advanceTimersByTimeAsync(60 * minute);
    expect(contents.loadURL).not.toHaveBeenCalled();
    expect(tab.phase).toEqual({ kind: 'loading' });
    expect(signIn.renew).toHaveBeenCalledTimes(3);
  });
});
