import type { CustomScheme } from 'electron';

import type { Logo } from './branding.ts';

/**
 * The scheme of the app's own page. It is not `plexara:`, which the operating system knows and
 * anybody can open. Nothing outside the app can open an address of this one.
 */
export const appScheme: CustomScheme = {
  scheme: 'plexara-desktop',
  privileges: { standard: true, secure: true },
};

export const appPageUrl = `${appScheme.scheme}://app/index.html`;

/** Every file the page may load. A request for anything else is refused, so no path is resolved. */
const files = new Map([
  [appPageUrl, { name: 'index.html', type: 'text/html; charset=utf-8' }],
  [
    `${appScheme.scheme}://app/page.js`,
    { name: 'page.js', type: 'text/javascript; charset=utf-8' },
  ],
  [`${appScheme.scheme}://app/mark.svg`, { name: 'mark.svg', type: 'image/svg+xml' }],
  [`${appScheme.scheme}://app/style.css`, { name: 'style.css', type: 'text/css; charset=utf-8' }],
]);

const contentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'self'",
  "img-src 'self'",
  "style-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** An image from outside may be an SVG. It gets its own colors, and nothing it could run or load. */
export function answerLogo({ type, data }: Logo): Response {
  return new Response(data, {
    headers: {
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'Content-Type': type,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function answerAppPage(
  request: Pick<Request, 'method' | 'url'>,
  read: (name: string) => Promise<string>,
): Promise<Response> {
  const file = files.get(request.url);
  if (request.method !== 'GET' || file === undefined) {
    return new Response(null, { status: 404 });
  }
  return new Response(await read(file.name), {
    headers: {
      'Content-Security-Policy': contentSecurityPolicy,
      'Content-Type': file.type,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
