import { EventEmitter } from 'node:events';

import type { App, Session, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import { confineEverything } from '../../src/main/confine.ts';

function createSession() {
  return Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: vi.fn<Session['setPermissionRequestHandler']>(),
    setPermissionCheckHandler: vi.fn<Session['setPermissionCheckHandler']>(),
    setDevicePermissionHandler: vi.fn<Session['setDevicePermissionHandler']>(),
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
      contents.emit(name, event);
      expect(event.preventDefault, name).toHaveBeenCalledOnce();
    }
  });
});
