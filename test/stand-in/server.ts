/**
 * Stands in for a Plexara system. It follows the contract of txn2/mcp-data-platform#3720 as far as
 * the app can see it, and is not an example of how to build the server's side.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { request as requestSecurely } from 'node:https';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';

interface Device {
  name: string;
  credential: string;
  previous?: string;
  cookies: Set<string>;
  /** The cookies of the real portal, if there is one. */
  real: string[];
}

export interface StandIn {
  readonly origin: string;
  /** What `/api/v1/admin/public/branding` answers. A test changes it to be old, or something else. */
  branding: unknown;
  /** How long a renewal takes, in milliseconds. */
  renewalTime: number;
  /** Takes the links for the app, where `plexara://` is not registered. */
  openLink?: (link: string) => void;
  /** The devices that are signed in. Emptying it is what an administrator's Remove does. */
  readonly devices: Set<Device>;
  /** The method and path of each request. Queries are left out, because they hold secrets. */
  readonly requests: string[];
  /** What answers each request. A test puts something hostile in the place of one. */
  readonly routes: Record<string, Handler>;
  /** Ends every cookie, as their 15 minutes do. */
  expireCookies(): void;
  close(): Promise<void>;
}

/** What the stand-in answers itself when there is a real portal behind it. */
const ownRoutes = /^\/portal\/(desktop|auth\/desktop|auth\/logout)(\/|$)/;

type Handler = (request: IncomingMessage, response: ServerResponse, url: URL) => unknown;

const secret = () => randomBytes(32).toString('base64url');
const hash = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

/** A real portal that has no support for the app yet. The stand-in adds that and passes the rest on. */
export interface RealPortal {
  origin: string;
  /** Has the person sign in there, and gives the cookies. */
  signIn: () => Promise<string[]>;
}

export async function startStandIn(name = 'ACME', port = 0, real?: RealPortal): Promise<StandIn> {
  const starts = new Map<string, { state: string; challenge: string; device: string }>();
  const codes = new Map<string, { challenge: string; device: string; real: string[] }>();
  const devices = new Set<Device>();
  const requests: string[] = [];
  const openToken = secret();

  const setupLink = () =>
    `plexara://connect?v=1&url=${encodeURIComponent(standIn.origin)}&name=${encodeURIComponent(name)}`;

  const issue = (response: ServerResponse, device: Device) => {
    const cookie = secret();
    device.cookies.add(cookie);
    response.setHeader(
      'Set-Cookie',
      [`session=${cookie}`, ...device.real].map((it) => `${it}; Path=/; HttpOnly; SameSite=Lax`),
    );
    sendJson(response, 200, { credential: device.credential });
  };
  const findDevice = (request: IncomingMessage) => {
    const cookie = /(?:^|; )session=([\w-]+)/.exec(request.headers.cookie ?? '')?.[1] ?? '';
    return [...devices].find((device) => device.cookies.has(cookie));
  };
  const findByCredential = (credential: string) =>
    [...devices].find((it) => it.credential === credential || it.previous === credential);

  const routes: Record<string, Handler> = {
    'GET /api/v1/admin/public/branding': (_request, response) => {
      sendJson(response, 200, standIn.branding);
    },
    'GET /api/v1/portal/me': (request, response) => {
      const device = findDevice(request);
      sendJson(response, device ? 200 : 401, device ? { name: 'Ana', device: device.name } : {});
    },
    'GET /portal/desktop': (_request, response) => {
      const open =
        standIn.openLink === undefined
          ? `<a href="${escape(setupLink())}">Set up the app</a>`
          : `<form method="post" action="/portal/desktop/open">
               <input type="hidden" name="token" value="${openToken}"><button>Set up the app</button>
             </form>`;
      sendPage(response, 'Plexara Desktop', open);
    },
    'POST /portal/desktop/open': async (request, response) => {
      // Another website cannot read the token, so it cannot have the app opened.
      if (new URLSearchParams(await text(request)).get('token') !== openToken) {
        sendJson(response, 403, {});
        return;
      }
      standIn.openLink?.(setupLink());
      sendPage(response, 'Plexara Desktop', '<p>Go to the app.</p>');
    },
    'GET /portal/': (request, response) => {
      if (findDevice(request)) {
        sendPage(response, escape(name), describePortal(escape(name)));
      } else {
        response.writeHead(302, { Location: '/portal/auth/login' }).end();
      }
    },
    'GET /portal/logo.svg': (_request, response) => {
      response
        .writeHead(200, { 'Content-Type': 'image/svg+xml' })
        .end(readFileSync('assets/plexara-mark.svg'));
    },
    'GET /portal/auth/login': (_request, response) => {
      sendPage(response, 'Sign in', '<h1>The sign-in page of the browser</h1>');
    },
    'GET /portal/auth/logout': (request, response) => {
      // With a cookie that has ended, nobody is known here, and nobody is signed out.
      const device = findDevice(request);
      if (device !== undefined) devices.delete(device);
      response.writeHead(204).end();
    },
    'GET /portal/auth/desktop': (_request, response, url) => {
      const start = secret();
      const read = (key: string) => url.searchParams.get(key) ?? '';
      starts.set(start, {
        state: read('state'),
        challenge: read('code_challenge'),
        device: read('device').slice(0, 100),
      });
      sendPage(
        response,
        'Sign in',
        `<form method="post" action="/portal/auth/desktop/confirm">
           <p>Sign in to Plexara Desktop as Ana?</p>
           <input type="hidden" name="start" value="${start}"><button>Continue</button>
         </form>`,
      );
    },
    'POST /portal/auth/desktop/confirm': async (request, response) => {
      const id = new URLSearchParams(await text(request)).get('start') ?? '';
      const start = starts.get(id);
      starts.delete(id);
      if (start === undefined) {
        sendJson(response, 400, {});
        return;
      }
      const code = secret();
      codes.set(code, { ...start, real: (await real?.signIn()) ?? [] });
      const query = new URLSearchParams({ v: '1', url: standIn.origin, state: start.state, code });
      const link = `plexara://auth?${query.toString()}`;
      if (standIn.openLink === undefined) {
        response.writeHead(303, { Location: link }).end();
        return;
      }
      standIn.openLink(link);
      sendPage(response, 'Signed in', '<p>Signed in. Go back to the app.</p>');
    },
    'POST /portal/auth/desktop/session': async (request, response) => {
      const { code = '', verifier = '' } = await readJson(request);
      const found = codes.get(code);
      codes.delete(code);
      if (found?.challenge !== hash(verifier)) {
        sendJson(response, 401, {});
        return;
      }
      const device = {
        name: found.device,
        credential: secret(),
        cookies: new Set<string>(),
        real: found.real,
      };
      devices.add(device);
      issue(response, device);
    },
    'POST /portal/auth/desktop/renew': async (request, response) => {
      const { credential = '' } = await readJson(request);
      const device = findByCredential(credential);
      if (device === undefined) {
        sendJson(response, 401, {});
        return;
      }
      device.previous = device.credential;
      device.credential = secret();
      setTimeout(() => {
        issue(response, device);
      }, standIn.renewalTime);
    },
    'POST /portal/auth/desktop/end': async (request, response) => {
      const { credential = '' } = await readJson(request);
      const device = findByCredential(credential);
      if (device === undefined) {
        sendJson(response, 401, {});
        return;
      }
      devices.delete(device);
      response.writeHead(204).end();
    },
  };

  const server = createServer((request, response) => {
    const url = URL.parse(`http://stand-in${request.url ?? '/'}`);
    // Another website can have its own name lead here.
    if (url === null || `http://${request.headers.host ?? ''}` !== standIn.origin) {
      sendJson(response, 400, {});
      return;
    }
    const route = `${request.method ?? ''} ${url.pathname}`;
    requests.push(route);
    const isOwn =
      real === undefined || ownRoutes.test(url.pathname) || route.endsWith('/public/branding');
    const handler = isOwn ? routes[route] : passTo(real.origin, () => standIn.origin);
    if (handler === undefined) {
      sendJson(response, 404, {});
      return;
    }
    Promise.resolve(handler(request, response, url)).catch(() => {
      if (!response.headersSent) sendJson(response, 400, {});
    });
  });
  const branding: unknown =
    real && (await (await fetch(`${real.origin}/api/v1/admin/public/branding`)).json());
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

  const standIn: StandIn = {
    origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    branding: {
      name: 'stand-in',
      version: '0.0.0',
      portal_title: `${name} Data Platform`,
      brand_name: name,
      portal_logo: '/portal/logo.svg',
      ...(branding as object | undefined),
      desktop: { version: 1, enabled: true, name },
    },
    renewalTime: 0,
    devices,
    requests,
    routes,
    expireCookies: () => {
      for (const device of devices) device.cookies.clear();
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
  return standIn;
}

/** What the browser and the pages of a portal use of an answer. `location` and cookies are changed. */
const passedOn = [
  'accept-ranges',
  'cache-control',
  'content-disposition',
  'content-encoding',
  'content-language',
  'content-length',
  'content-range',
  'content-security-policy',
  'content-type',
  'cross-origin-opener-policy',
  'cross-origin-resource-policy',
  'etag',
  'last-modified',
  'link',
  'permissions-policy',
  'referrer-policy',
  'retry-after',
  'vary',
  'x-content-type-options',
  'x-frame-options',
  'x-matching-events',
  'x-matching-events-capped',
  'x-oldest-event',
  'x-saved-events',
];

function passHead(answer: IncomingMessage, response: ServerResponse, origin: string, own: string) {
  const { location, 'set-cookie': cookies } = answer.headers;
  response.statusCode = answer.statusCode ?? 502;
  for (const name of passedOn) {
    const value = answer.headers[name];
    if (value !== undefined) response.setHeader(name, value);
  }
  if (location !== undefined) response.setHeader('location', location.replace(origin, own));
  // The app reaches the stand-in without TLS, on this computer only.
  const usable = cookies?.map((it) => it.replace(/; *(secure|domain=[^;]*)/gi, ''));
  if (usable !== undefined) response.setHeader('set-cookie', usable);
  response.flushHeaders();
}

/** Passes a request on as if it came from a page of the real portal, and its answer back. */
function passTo(origin: string, own: () => string): Handler {
  return (request, response) => {
    const { origin: from, referer } = request.headers;
    // The parts are apart, so that no path can name another host.
    const { hostname, port, host } = new URL(origin);
    const passed = requestSecurely({
      hostname,
      port,
      path: request.url,
      method: request.method,
      headers: {
        ...request.headers,
        host,
        ...(from !== undefined && { origin: from.replace(own(), origin) }),
        ...(referer !== undefined && { referer: referer.replace(own(), origin) }),
      },
    });
    passed.once('response', (answer) => {
      try {
        passHead(answer, response, origin, own());
      } catch {
        sendJson(response, 502, {}); // a status or a header that is not valid
        answer.destroy();
        return;
      }
      answer.pipe(response);
    });
    passed.once('error', () => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    });
    response.once('close', () => passed.destroy());
    request.pipe(passed);
  };
}

/** Reads a body that a form on another page cannot send. */
async function readJson(request: IncomingMessage): Promise<Record<string, string>> {
  if (request.headers['content-type'] !== 'application/json') throw new Error('not JSON');
  return JSON.parse(await text(request)) as Record<string, string>;
}

/** A page that uses what the app gives it, for a person who tries the app with the stand-in. */
function describePortal(name: string): string {
  return `<h1>${name}</h1><p>Signed in as Ana</p>
    <p><button id="count">One more unread</button> <button id="clear">All read</button>
    <button id="alert">Notify me</button></p><p id="opened"></p>
    <script>
      const app = window.plexaraDesktop;
      let unread = 0;
      const count = (next) => app?.setUnread((unread = next));
      document.getElementById('count').onclick = () => count(unread + 1);
      document.getElementById('clear').onclick = () => count(0);
      document.getElementById('alert').onclick = () => app?.notify({
        id: String(Date.now()),
        title: 'Ana mentioned you',
        body: 'In the report on last month',
        path: '/portal/?item=' + unread,
      });
      app?.onOpen((path) => {
        document.getElementById('opened').textContent = 'Opened ' + path;
      });
    </script>`;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

function sendPage(response: ServerResponse, title: string, body: string): void {
  response
    .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    .end(`<!doctype html><html lang="en"><title>${title}</title><body>${body}</body></html>`);
}

function escape(value: string): string {
  return value.replace(/[&<>"']/g, (character) => `&#${String(character.charCodeAt(0))};`);
}
