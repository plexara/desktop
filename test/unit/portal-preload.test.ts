import { EventEmitter } from 'node:events';

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Mock } from 'vitest';

import { portalChannels } from '../../src/shared/portal.ts';
import type { PlexaraDesktop } from '../../src/shared/portal.ts';

interface Ipc {
  /** What the page got, by name. */
  given: Record<string, unknown>;
  send: Mock<(channel: string, value?: unknown) => void>;
  invoke: Mock<(channel: string) => Promise<boolean>>;
  on: Mock<(channel: string, listener: (...values: unknown[]) => void) => void>;
}
const ipc = vi.hoisted((): Ipc => ({
  given: {},
  send: vi.fn(),
  invoke: vi.fn(),
  on: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcRenderer: ipc,
  contextBridge: {
    exposeInMainWorld: (name: string, value: unknown) => {
      ipc.given[name] = value;
    },
  },
}));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  ipc.given = {};
});

/** Loads the preload in a page, as Electron does. */
async function load({
  address = 'https://data.example.com/portal/',
  isTop = true,
  origin = new URL(address).origin,
} = {}) {
  const window = {};
  vi.stubGlobal('window', Object.assign(window, { top: isTop ? window : {} }));
  vi.stubGlobal('location', new URL(address));
  vi.stubGlobal('origin', origin);
  const userActivation = { isActive: false };
  vi.stubGlobal('navigator', { userActivation });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const messages = new EventEmitter();
  ipc.on.mockImplementation((channel, listener) => messages.on(channel, listener));
  await import('../../src/page/portal-preload.ts');
  return { app: ipc.given['plexaraDesktop'] as PlexaraDesktop, userActivation, messages };
}

const sent = (channel: string) =>
  ipc.send.mock.calls.filter(([name]) => name === channel).map(([, value]) => value);

describe('the preload of a portal', () => {
  it('gives the page six things under one name', async () => {
    const { app } = await load();
    expect(Object.keys(ipc.given)).toEqual(['plexaraDesktop']);
    expect(Object.keys(app).sort()).toEqual(
      ['notify', 'onOpen', 'renewSession', 'setUnread', 'signIn', 'version'].sort(),
    );
    expect(app.version).toBe(1);
    expect(ipc.send).not.toHaveBeenCalled(); // nothing before the page asks for it
  });

  it.each([
    ['a frame', { isTop: false }],
    ['a page in a sandbox', { origin: 'null' }],
    ['a page beside the portal', { address: 'https://data.example.com/api/v1/' }],
    ['a page with a name like it', { address: 'https://data.example.com/portals/' }],
    ['a public page of a share', { address: 'https://data.example.com/portal/view/token' }],
    ['a stored file', { address: 'https://data.example.com/portal/refs/a/report.html' }],
    ['the same in another way of writing', { address: 'https://data.example.com/portal//%76iew/' }],
  ])('gives nothing to %s', async (_case, page) => {
    await load(page);
    expect(ipc.given).toEqual({});
  });

  it('shares a renewal that runs, and answers yes or no', async () => {
    const { app } = await load();
    let finish: (answer: boolean) => void = () => undefined;
    ipc.invoke.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const answers = Promise.all([app.renewSession(), app.renewSession()]);
    finish(true);
    expect(await answers).toEqual([true, true]);
    expect(ipc.invoke).toHaveBeenCalledExactlyOnceWith(portalChannels.renew);
    ipc.invoke.mockResolvedValueOnce(false);
    expect(await app.renewSession()).toBe(false);
  });

  it('says whether the person pressed something', async () => {
    const { app, userActivation } = await load();
    app.signIn();
    userActivation.isActive = true;
    app.signIn();
    expect(sent(portalChannels.signIn)).toEqual([false, true]);
  });

  it('passes on the last count, and not every one before it', async () => {
    const { app } = await load();
    for (let count = 1; count <= 1000; count += 1) app.setUnread(count);
    app.setUnread('7' as unknown as number);
    expect(ipc.send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(sent(portalChannels.unread)).toEqual([1000]);
    app.setUnread(0);
    vi.advanceTimersByTime(100);
    expect(sent(portalChannels.unread)).toEqual([1000, 0]);
    vi.advanceTimersByTime(1000);
    expect(ipc.send).toHaveBeenCalledTimes(2);
  });

  it('passes on the texts of a notification, and no more of them than it needs', async () => {
    const { app } = await load();
    const alert = { id: '1', title: 'Ana', body: 'Hello', path: '/portal/' };
    app.notify({ ...alert, icon: 'https://example.com/' } as typeof alert);
    const long = 'a'.repeat(1_000_000);
    app.notify({ id: long, title: long, body: long, path: long });
    app.notify({ id: 1, title: {}, body: null } as unknown as typeof alert);
    const [first, second, third] = sent(portalChannels.alert);
    expect(first).toEqual(alert);
    // Enough to be refused or cut, also when each character counts twice.
    const lengths = Object.values(second as object).map((text: string) => text.length);
    expect(lengths).toEqual([401, 201, 601, 4097]);
    expect(third).toEqual({ id: undefined, title: undefined, body: undefined, path: undefined });
  });

  it('is quiet after 20 messages in a second', async () => {
    const { app } = await load();
    const flood = () => {
      ipc.send.mockClear();
      for (let count = 0; count < 100; count += 1) {
        app.notify({ id: '1', title: 'a', body: '', path: '/portal/' });
        app.signIn();
        app.onOpen(() => undefined);
      }
      return ipc.send.mock.calls.length;
    };
    expect(flood()).toBe(20);
    vi.advanceTimersByTime(999);
    expect(flood()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(flood()).toBe(20);
  });

  it('hands the path of a notification to the last callback', async () => {
    const { app, messages } = await load();
    messages.emit(portalChannels.open, {}, '/portal/early'); // nobody listens yet
    const first = vi.fn();
    const second = vi.fn();
    app.onOpen(first);
    app.onOpen(second);
    expect(sent(portalChannels.listen)).toHaveLength(2);
    messages.emit(portalChannels.open, {}, '/portal/a');
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledExactlyOnceWith('/portal/a');
  });
});
