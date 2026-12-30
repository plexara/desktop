import type { CustomScheme } from 'electron';

/**
 * The scheme of the app's own page. It is not `plexara:`, which will be
 * registered with the operating system for links from outside (milestone 2). Nothing outside the app can open an address of this scheme.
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
  [`${appScheme.scheme}://app/style.css`, { name: 'style.css', type: 'text/css; charset=utf-8' }],
]);

const contentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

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
