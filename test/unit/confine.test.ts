import { EventEmitter } from 'node:events';

import type { App, Session, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import { confineEverything, permitPage, permitSession } from '../../src/main/confine.ts';

function createSession() {
  return Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: vi.fn<Session['setPermissionRequestHandler']>(),
    setPermissionCheckHandler: vi.fn<Session['setPermissionCheckHandler']>(),
    setDevicePermissionHandler: vi.fn<Session['setDevicePermissionHandler']>(),
    setSpellCheckerEnabled: vi.fn(),
  });
}

function createContents() {
  return Object.assign(new EventEmitter(), {
    setWindowOpenHandler: vi.fn<WebContents['setWindowOpenHandler']>(),
  });
}

describe('confineEverything', () => {
  it('refuses every permission and download in a session created later', () => {
    const app = new EventEmitter();
    confineEverything(app as App);
    const session = createSession();

    app.emit('session-created', session);

    const answer = vi.fn();
    const contents = createContents() as unknown as WebContents;
    const details = { isMainFrame: true, requestingUrl: 'https://data.example.com/' };
    session.setPermissionRequestHandler.mock.calls[0]?.[0]?.(contents, 'media', answer, details);
    expect(answer).toHaveBeenCalledExactlyOnceWith(false);
    expect(session.setPermissionCheckHandler.mock.calls[0]?.[0]).toBeTypeOf('function');
    expect(
      session.setPermissionCheckHandler.mock.calls[0]?.[0]?.(contents, 'hid', '', details),
    ).toBe(false);
    expect(session.setDevicePermissionHandler.mock.calls[0]?.[0]).toBeTypeOf('function');
    expect(
      session.setDevicePermissionHandler.mock.calls[0]?.[0]?.({
        deviceType: 'usb',
        origin: 'https://data.example.com',
        device: {} as Electron.USBDevice,
      }),
    ).toBe(false);
    const download = { preventDefault: vi.fn() };
    session.emit('will-download', download);
    expect(download.preventDefault).toHaveBeenCalledOnce();
  });

  it('gives no certificate of the computer to a page', () => {
    const app = new EventEmitter();
    confineEverything(app as App);
    const event = { preventDefault: vi.fn() };
    const choose = vi.fn();
    app.emit('select-client-certificate', event, null, 'https://example.com/', [{}], choose);
    expect(event.preventDefault).toHaveBeenCalledOnce(); // or Electron takes the first
    expect(choose).toHaveBeenCalledExactlyOnceWith();
  });

  it.each([
    ['darwin', true],
    ['win32', false],
    ['linux', false],
  ])('checks the spelling only where nothing is downloaded for it: %s', (platform, isOn) => {
    const app = new EventEmitter();
    confineEverything(app as App);
    const session = createSession();
    vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
    app.emit('session-created', session);
    vi.unstubAllGlobals();
    expect(session.setSpellCheckerEnabled).toHaveBeenCalledExactlyOnceWith(isOn);
  });

  it('refuses new windows, navigation, redirects and webviews in a page created later', () => {
    const app = new EventEmitter();
    confineEverything(app as App);
    const contents = createContents();

    app.emit('web-contents-created', {}, contents);

    const open = contents.setWindowOpenHandler.mock.calls[0]?.[0];
    expect(open?.({ url: 'https://data.example.com' } as Electron.HandlerDetails)).toEqual({
      action: 'deny',
    });
    for (const name of ['will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
      const event = { preventDefault: vi.fn() };
      contents.emit(name, { ...event, url: 'https://data.example.com/', isMainFrame: true });
      expect(event.preventDefault, name).toHaveBeenCalledOnce();
    }
  });
});

const origin = 'https://data.example.com';

describe('permitSession', () => {
  function start(isPermitted: boolean) {
    const app = new EventEmitter();
    confineEverything(app as App);
    const session = createSession();
    app.emit('session-created', session);
    if (isPermitted) permitSession(session as unknown as Session, origin);
    const contents = createContents() as unknown as WebContents;
    return {
      session,
      /** What the two handlers say. They must agree. */
      ask: (permission: string, requester: string) => {
        const answer = vi.fn<(isGranted: boolean) => void>();
        const details = { isMainFrame: true, requestingUrl: requester };
        const request = session.setPermissionRequestHandler.mock.calls[0]?.[0];
        request?.(contents, permission as 'media', answer, details);
        const check = session.setPermissionCheckHandler.mock.calls[0]?.[0];
        return [
          answer.mock.calls[0]?.[0],
          check?.(contents, permission as 'media', requester, details),
        ];
      },
    };
  }

  it('gives a system the two permissions the portal uses', () => {
    const { ask } = start(true);
    expect(ask('clipboard-sanitized-write', `${origin}/`)).toEqual([true, true]);
    expect(ask('fullscreen', `${origin}/portal/`)).toEqual([true, true]);
    for (const permission of ['media', 'geolocation', 'notifications', 'clipboard-read', 'hid']) {
      expect(ask(permission, `${origin}/`), permission).toEqual([false, false]);
    }
  });

  it.each([
    'https://example.com/',
    'http://data.example.com/',
    'https://data.example.com:8443/',
    'null',
    '',
  ])('gives a frame of "%s" nothing', (requester) => {
    expect(start(true).ask('fullscreen', requester)).toEqual([false, false]);
  });

  it('gives a session without a system nothing', () => {
    expect(start(false).ask('fullscreen', `${origin}/`)).toEqual([false, false]);
    expect(start(false).ask('fullscreen', '')).toEqual([false, false]);
  });

  it('lets only a system save files', () => {
    for (const isPermitted of [true, false]) {
      const download = { preventDefault: vi.fn() };
      start(isPermitted).session.emit('will-download', download);
      expect(download.preventDefault).toHaveBeenCalledTimes(isPermitted ? 0 : 1);
    }
  });
});

describe('permitPage', () => {
  function start(mayOpen = true) {
    const app = new EventEmitter();
    confineEverything(app as App);
    const contents = createContents();
    app.emit('web-contents-created', {}, contents);
    const window = { action: 'allow' } as const;
    const page = {
      origin,
      mayOpen: vi.fn<(url: URL) => boolean>(() => mayOpen),
      openOutside: vi.fn<(address: string) => void>(),
      openLink: vi.fn<(url: URL) => void>(),
      openWindow: () => window,
    };
    permitPage(contents as unknown as WebContents, page);
    return {
      page,
      goes: (url: string, isMainFrame = true) =>
        ['will-frame-navigate', 'will-redirect'].map((name) => {
          const event = { preventDefault: vi.fn(), url, isMainFrame };
          contents.emit(name, event);
          return event.preventDefault.mock.calls.length === 0;
        }),
      open: (url: string, details: Partial<Electron.HandlerDetails> = {}) =>
        contents.setWindowOpenHandler.mock.calls[0]?.[0]({
          url,
          disposition: 'foreground-tab',
          ...details,
        } as Electron.HandlerDetails),
    };
  }

  it('does the same for a system of a development build', () => {
    const { page, open } = start();
    page.origin = 'http://127.0.0.1:8080';
    open('http://127.0.0.1:8080/portal/');
    expect(page.openLink).toHaveBeenCalledOnce();
  });

  it('lets a page go where its system says it may', () => {
    const { goes, page } = start();
    expect(goes(`${origin}/portal/a?b`)).toEqual([true, true]);
    expect(page.mayOpen.mock.calls[0]?.[0].href).toBe(`${origin}/portal/a?b`);
    expect(page.openOutside).not.toHaveBeenCalled();
    expect(start(false).goes(`${origin}/portal/auth/login`)).toEqual([false, false]);
  });

  it.each([
    'https://example.com/',
    'https://data.example.com.example.net/',
    'https://data.example.com:8443/',
    'http://data.example.com/',
    'file:///etc/passwd',
    'blob:https://data.example.com/0',
    'data:text/html,hello',
    'plexara-desktop://app/index.html',
  ])('keeps the page from %s and hands it over', (address) => {
    const { goes, open, page } = start();
    expect(goes(address)).toEqual([false, false]);
    expect(open(address)).toEqual({ action: 'deny' });
    expect(page.mayOpen).not.toHaveBeenCalled();
    expect(page.openOutside.mock.calls).toEqual([[address], [address], [address]]);
  });

  it('hands over nothing that is not an address', () => {
    const { goes, page } = start();
    expect(goes('nonsense')).toEqual([false, false]);
    expect(page.openOutside).not.toHaveBeenCalled();
  });

  it('lets a frame load what a frame of a browser may', () => {
    const { goes, page } = start();
    for (const address of [
      'https://example.com/',
      'http://example.com/',
      'about:srcdoc',
      'data:,a',
      'blob:null/1',
    ]) {
      expect(goes(address, false), address).toEqual([true, true]);
    }
    for (const address of ['file:///etc/passwd', 'plexara://connect', 'plexara-desktop://app/']) {
      expect(goes(address, false), address).toEqual([false, false]);
    }
    expect(page.openOutside).not.toHaveBeenCalled();
  });

  it('opens a link to a page of the system where it is', () => {
    const { page, open } = start();
    expect(open(`${origin}/portal/a?b#c`)).toEqual({ action: 'deny' });
    expect(page.openLink.mock.calls.map(([url]) => url.href)).toEqual([`${origin}/portal/a?b#c`]);
    expect(page.openOutside).not.toHaveBeenCalled();
  });

  it('gives the system a window when the click or the page asks for one', () => {
    const { page, open } = start();
    const postBody = { contentType: 'text/plain', data: [] };
    for (const details of [
      { disposition: 'background-tab' },
      { disposition: 'new-window' },
      { postBody },
    ] as const)
      expect(open(`${origin}/portal/`, details)).toEqual({ action: 'allow' });
    expect(page.openLink).not.toHaveBeenCalled();
  });

  it('gives no window for another address, however it was clicked', () => {
    const { page, open } = start();
    expect(open('https://example.com/', { disposition: 'new-window' })).toEqual({ action: 'deny' });
    expect(page.openOutside).toHaveBeenCalledExactlyOnceWith('https://example.com/');
  });
});
