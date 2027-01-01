import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import {
  hearPortal,
  readAlert,
  readCount,
  readPortalPath,
} from '../../src/main/portal-messages.ts';
import { portalChannels } from '../../src/shared/portal.ts';
import { FakeContents } from './electron.ts';

const origin = 'https://data.example.com';
const alert = { id: '1', title: 'Ana', body: 'Hello', path: '/portal/inbox' };

function listen(address = `${origin}/portal/`) {
  const contents = new FakeContents();
  void contents.loadURL(address);
  const page = {
    origin,
    isCurrent: vi.fn(() => true),
    renewSession: vi.fn(() => Promise.resolve(true)),
    signIn: vi.fn(),
    setUnread: vi.fn(),
    notify: vi.fn(),
    listen: vi.fn(),
  };
  hearPortal(contents as unknown as WebContents, page);
  /** Says everything that a page can say, and gives how much of it was heard. */
  const sayAll = async (frame?: FakeContents['mainFrame'] | null) => {
    contents.say(portalChannels.signIn, true, frame);
    contents.say(portalChannels.unread, 1, frame);
    contents.say(portalChannels.alert, alert, frame);
    contents.say(portalChannels.listen, undefined, frame);
    const answer = await contents.ask(portalChannels.renew, frame);
    const { renewSession, signIn, setUnread, notify, listen: heard } = page;
    const calls = [renewSession, signIn, setUnread, notify, heard].map(
      (it) => it.mock.calls.length,
    );
    return { answer, calls };
  };
  return { contents, page, sayAll };
}

const nothing = { answer: false, calls: [0, 0, 0, 0, 0] };

describe('hearPortal', () => {
  it('hears the top frame of a page of the portal', async () => {
    const { page, sayAll } = listen();
    expect(await sayAll()).toEqual({ answer: true, calls: [1, 1, 1, 1, 1] });
    expect(page.signIn).toHaveBeenCalledWith(true);
    expect(page.setUnread).toHaveBeenCalledWith(1);
    expect(page.notify).toHaveBeenCalledWith(alert);
  });

  it.each([
    'https://example.com/portal/',
    'https://data.example.com.evil.example.com/portal/',
    'https://data.example.com:8443/portal/',
    'http://data.example.com/portal/',
    `${origin}/`,
    `${origin}/portal`,
    `${origin}/portals/`,
    `${origin}/api/v1/portal/`,
    `${origin}/portal/../api/`,
    `${origin}/portal/view/token`, // anybody can write a public page
    `${origin}/portal/refs/a/report.html`,
    `${origin}/portal/%76iew/token`,
    `${origin}/portal//refs/a`,
    `${origin}/portal/auth/login`,
    `${origin}/portal/%`,
    `blob:${origin}/portal/`,
    'data:text/html,/portal/',
    'about:blank',
  ])('hears nothing from %s', async (address) => {
    expect(await listen(address).sayAll()).toEqual(nothing);
  });

  it('hears nothing from a frame in the page, or one that is gone', async () => {
    const { contents, sayAll } = listen();
    expect(await sayAll({ ...contents.mainFrame })).toEqual(nothing); // also with the same address
    expect(await sayAll(null)).toEqual(nothing);
  });

  it('hears nothing from a page in a sandbox, which has the address and not the origin', async () => {
    const { contents, sayAll } = listen();
    contents.mainFrame.origin = 'null';
    expect(await sayAll()).toEqual(nothing);
  });

  it('hears nothing from a page that inherits the origin at another address', async () => {
    const { contents, sayAll } = listen();
    contents.mainFrame.url = 'https://example.com/portal/';
    expect(await sayAll()).toEqual(nothing);
  });

  it('hears nothing from a page that is ending', async () => {
    const { page, sayAll } = listen();
    page.isCurrent.mockReturnValue(false);
    expect(await sayAll()).toEqual(nothing);
  });

  it('passes on what it can read, and nothing else', async () => {
    const { contents, page } = listen();
    page.renewSession.mockResolvedValue(false);
    expect(await contents.ask(portalChannels.renew)).toBe(false);
    for (const value of [undefined, 'true', 1, {}]) contents.say(portalChannels.signIn, value);
    expect(page.signIn.mock.calls).toEqual([[false], [false], [false], [false]]);
    contents.say(portalChannels.unread, '3');
    contents.say(portalChannels.alert, { ...alert, path: 'https://example.com/' });
    expect(page.setUnread).not.toHaveBeenCalled();
    expect(page.notify).not.toHaveBeenCalled();
  });
});

describe('readCount', () => {
  it.each([
    [0, 0],
    [7, 7],
    [9999, 9999],
    [10_000, 9999],
    [1e300, 9999],
  ])('reads %s', (value, count) => {
    expect(readCount(value)).toBe(count);
  });

  it.each([-1, 1.5, NaN, Infinity, '3', null, undefined, [3], { valueOf: () => 3 }])(
    'refuses %s',
    (value) => {
      expect(readCount(value)).toBeUndefined();
    },
  );
});

describe('readAlert', () => {
  it('takes four texts and nothing more', () => {
    const more = { ...alert, icon: 'https://example.com/a.png', actions: [], silent: false };
    expect(readAlert(more, origin)).toEqual(alert);
    expect(readAlert({ ...alert, body: '' }, origin)).toEqual({ ...alert, body: '' });
  });

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a text', 'Hello'],
    ['no id', { ...alert, id: undefined }],
    ['an empty id', { ...alert, id: '' }],
    ['a number as an id', { ...alert, id: 1 }],
    ['an id that is too long', { ...alert, id: 'a'.repeat(201) }],
    ['a title that is no text', { ...alert, title: ['Ana'] }],
    ['a body that is no text', { ...alert, body: 1 }],
    ['no title', { ...alert, title: '' }],
    ['a title that nobody can see', { ...alert, title: '\u200b\u2067 \u0301' }],
    ['no path', { ...alert, path: undefined }],
    ['a path that is too long', { ...alert, path: `/portal/${'a'.repeat(2041)}` }],
    ['a path to another place', { ...alert, path: '/api/v1/admin' }],
  ])('refuses %s', (_case, value) => {
    expect(readAlert(value, origin)).toBeUndefined();
  });

  it.each([
    ['/portal/view/token', '/portal/'],
    [`${origin}/portal/refs/a/report.html?a=1`, '/portal/'],
    ['/portal/auth/logout', '/portal/'],
    ['/portal/inbox?a=1', '/portal/inbox?a=1'],
    ['/portal/..%2fapi/v1', undefined],
    ['/portal', undefined],
    ['https://example.com/portal/view/token', undefined],
  ])('opens for %s the page %s', (path, opened) => {
    expect(readAlert({ ...alert, path }, origin)?.path).toBe(opened);
  });

  it('takes the longest id and path', () => {
    const long = { ...alert, id: 'a'.repeat(200), path: `/portal/${'a'.repeat(2040)}` };
    expect(readAlert(long, origin)).toEqual(long);
  });

  it('shortens the texts, and makes one line of each', () => {
    const texts = { title: 'a'.repeat(101), body: '😀'.repeat(301) };
    expect(readAlert({ ...alert, ...texts }, origin)).toMatchObject({
      title: 'a'.repeat(100),
      body: '😀'.repeat(300),
    });
    const forged = { title: 'Ana\n\nPlexara Desktop', body: 'a\u0000b\u2028c \u202egpj.exe' };
    expect(readAlert({ ...alert, ...forged }, origin)).toMatchObject({
      title: 'Ana Plexara Desktop',
      body: 'a b c gpj.exe',
    });
  });
});

describe('readPortalPath', () => {
  it.each([
    ['/portal/', '/portal/'],
    ['/portal/assets?a=1#b', '/portal/assets?a=1#b'],
    ['/portal/a/../b', '/portal/b'],
    [`${origin}/portal/a`, '/portal/a'],
    ['/portal/authors', '/portal/authors'],
    ['/portal/views/1', '/portal/views/1'],
    ['/portal/a/view/refs/auth', '/portal/a/view/refs/auth'],
    ['/portal/a%20b//c%2Fd?e=%', '/portal/a%20b//c%2Fd?e=%'],
    ['/portal/a..b/...', '/portal/a..b/...'],
  ])('reads %s', (path, expected) => {
    expect(readPortalPath(path, origin)).toBe(expected);
  });

  it.each([
    '',
    '/',
    '/portal',
    'portal/x/../..',
    '/portal/../api/v1',
    '/portal/%2e%2e/api/v1',
    '/portal/auth/logout',
    '/portal/x/../auth/logout',
    '/portal/auth',
    '/portal/%61uth/logout',
    '/portal//auth/logout',
    '/portal/%2F%2fauth/logout',
    '/portal/%5Cauth/logout',
    '/portal/auth%2Flogout',
    '/portal/x%2F..%2Fauth/logout',
    '/portal/..%2fapi/v1',
    '/portal/x%2F.',
    '/portal/view/token',
    '/portal/%76iew/token',
    '/portal//view/token',
    '/portal/refs/a/report.html',
    '/portal/ref%73/a',
    '/portal/%',
    '/portal/%ff',
    '//example.com/portal/',
    '\\\\example.com\\portal\\',
    '/\t/example.com/portal/',
    'https://example.com/portal/',
    'https://data.example.com@example.com/portal/',
    'http://data.example.com/portal/',
    'javascript:/portal/',
    'file:///portal/',
    `blob:${origin}/portal/`,
    'http://[',
  ])('refuses %j', (path) => {
    expect(readPortalPath(path, origin)).toBeUndefined();
  });
});
