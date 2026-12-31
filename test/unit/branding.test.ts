import { describe, expect, it, vi } from 'vitest';

import { fetchLogo } from '../../src/main/branding.ts';
import type { Fetch } from '../../src/main/branding.ts';

const origin = 'https://data.example.com';
const logo = 'https://example.com/logo.svg';
const svg = (body = '<svg/>', type = 'image/svg+xml', status = 200) =>
  new Response(body, { status, headers: { 'Content-Type': type } });

/** Answers the branding with `branding`, and everything else with `answer`. */
function serve(branding: unknown, answer = svg()) {
  return vi.fn<Fetch>((address) =>
    Promise.resolve(address.endsWith('/public/branding') ? Response.json(branding) : answer),
  );
}

describe('fetchLogo', () => {
  it('gives the image, asked for without cookies or redirects', async () => {
    const fetch = serve({ portal_logo: logo });
    const found = await fetchLogo(origin, false, fetch);
    expect(found?.type).toBe('image/svg+xml');
    expect(found?.data.toString()).toBe('<svg/>');
    expect(fetch.mock.calls.map(([address]) => address)).toEqual([
      `${origin}/api/v1/admin/public/branding`,
      logo,
    ]);
    for (const [, options] of fetch.mock.calls) {
      expect(options).toMatchObject({ credentials: 'omit', redirect: 'error' });
    }
  });

  it.each([
    [false, { portal_logo: '/a', portal_logo_light: '/b', portal_logo_dark: '/c' }, '/b'],
    [true, { portal_logo: '/a', portal_logo_light: '/b', portal_logo_dark: '/c' }, '/c'],
    [false, { portal_logo: '/a', portal_logo_light: '' }, '/a'],
    [true, { portal_logo: '/a', portal_logo_dark: 7 }, '/a'],
  ])('chooses as the portal does, dark: %s', async (isDark, branding, path) => {
    const fetch = serve(branding);
    expect(await fetchLogo(origin, isDark, fetch)).toBeDefined();
    expect(fetch).toHaveBeenLastCalledWith(origin + path, expect.anything());
  });

  it.each([
    'http://example.com/logo.svg',
    'http://169.254.169.254/latest',
    'file:///etc/passwd',
    'data:image/svg+xml,<svg/>',
    'plexara-desktop://app/index.html',
    'https://',
    '',
    7,
    undefined,
  ])('asks nothing of %s', async (address) => {
    const fetch = serve({ portal_logo: address });
    expect(await fetchLogo(origin, false, fetch)).toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('takes a logo of its own from a system of a development build', async () => {
    const own = 'http://127.0.0.1:8801';
    expect(await fetchLogo(own, false, serve({ portal_logo: '/logo.svg' }))).toBeDefined();
  });

  it.each(['png', 'jpeg', 'webp', 'gif', 'x-icon', 'vnd.microsoft.icon'])(
    'takes %s',
    async (type) => {
      const answer = svg('x', `image/${type}; charset=utf-8`);
      const found = await fetchLogo(origin, false, serve({ portal_logo: logo }, answer));
      expect(found?.type).toBe(`image/${type}`);
    },
  );

  it.each([
    ['a page', svg('<html>', 'text/html')],
    ['a type that only looks like an image', svg('x', 'text/image/png')],
    ['a type that begins like an image', svg('x', 'image/png-page')],
    ['an error', svg('<svg/>', 'image/svg+xml', 404)],
    ['no type', new Response(new Uint8Array(1))],
    ['an image over a megabyte', svg('x'.repeat(1024 * 1024 + 1))],
  ])('refuses %s', async (_case, answer) => {
    expect(await fetchLogo(origin, false, serve({ portal_logo: logo }, answer))).toBeUndefined();
  });

  it('takes an image of a megabyte', async () => {
    const answer = svg('x'.repeat(1024 * 1024));
    expect(await fetchLogo(origin, false, serve({ portal_logo: logo }, answer))).toBeDefined();
  });

  it('gives nothing when the system does not answer, or not as Plexara', async () => {
    const refuse = () => Promise.reject(new Error('net::ERR_FAILED'));
    expect(await fetchLogo(origin, false, refuse)).toBeUndefined();
    expect(await fetchLogo(origin, false, serve([]))).toBeUndefined();
  });
});
