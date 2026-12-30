/**
 * Stands in for a Plexara system. It follows the contract of txn2/mcp-data-platform#3720 as far as
 * the app can see it, and is not an example of how to build the server's side.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';

interface Device {
  name: string;
  credential: string;
  previous?: string;
  cookies: Set<string>;
}

export interface StandIn {
  readonly origin: string;
  /** What `/api/v1/admin/public/branding` answers. A test changes it to be old, or something else. */
  branding: unknown;
  /** The devices that are signed in. Emptying it is what an administrator's Remove does. */
  readonly devices: Set<Device>;
  /** The method and path of each request. Queries are left out, because they hold secrets. */
  readonly requests: string[];
  /** Ends every cookie, as their 15 minutes do. */
  expireCookies(): void;
  close(): Promise<void>;
}

type Handler = (request: IncomingMessage, response: ServerResponse, url: URL) => unknown;

const secret = () => randomBytes(32).toString('base64url');
const hash = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

export async function startStandIn(name = 'ACME', port = 0): Promise<StandIn> {
  const starts = new Map<string, { state: string; challenge: string; device: string }>();
  const codes = new Map<string, { challenge: string; device: string }>();
  const devices = new Set<Device>();
  const requests: string[] = [];

  const issue = (response: ServerResponse, device: Device) => {
    const cookie = secret();
    device.cookies.add(cookie);
    response.setHeader('Set-Cookie', `session=${cookie}; Path=/; HttpOnly; SameSite=Lax`);
    sendJson(response, 200, { credential: device.credential });
  };
  const findDevice = (request: IncomingMessage) => {
    const cookie = /(?:^|; )session=([\w-]+)/.exec(request.headers.cookie ?? '')?.[1] ?? '';
    return [...devices].find((device) => device.cookies.has(cookie));
  };

  const routes: Record<string, Handler> = {
    'GET /api/v1/admin/public/branding': (_request, response) => {
      sendJson(response, 200, standIn.branding);
    },
    'GET /api/v1/portal/me': (request, response) => {
      const device = findDevice(request);
      sendJson(response, device ? 200 : 401, device ? { name: 'Ana', device: device.name } : {});
    },
    'GET /portal/desktop': (_request, response) => {
      const link = `plexara://connect?v=1&url=${encodeURIComponent(standIn.origin)}&name=${encodeURIComponent(name)}`;
      sendPage(response, 'Plexara Desktop', `<a href="${escape(link)}">Set up the app</a>`);
    },
    'GET /portal/': (request, response) => {
      if (findDevice(request)) {
        sendPage(response, escape(name), `<h1>${escape(name)}</h1><p>Signed in as Ana</p>`);
      } else {
        response.writeHead(302, { Location: '/portal/auth/login' }).end();
      }
    },
    'GET /portal/auth/login': (_request, response) => {
      sendPage(response, 'Sign in', '<h1>The sign-in page of the browser</h1>');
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
      codes.set(code, start);
      const query = new URLSearchParams({ v: '1', url: standIn.origin, state: start.state, code });
      response.writeHead(303, { Location: `plexara://auth?${query.toString()}` }).end();
    },
    'POST /portal/auth/desktop/session': async (request, response) => {
      const { code = '', verifier = '' } = await readJson(request);
      const found = codes.get(code);
      codes.delete(code);
      if (found?.challenge !== hash(verifier)) {
        sendJson(response, 401, {});
        return;
      }
      const device = { name: found.device, credential: secret(), cookies: new Set<string>() };
      devices.add(device);
      issue(response, device);
    },
    'POST /portal/auth/desktop/renew': async (request, response) => {
      const { credential = '' } = await readJson(request);
      const device = [...devices].find((candidate) =>
        [candidate.credential, candidate.previous].includes(credential),
      );
      if (device === undefined) {
        sendJson(response, 401, {});
        return;
      }
      device.previous = device.credential;
      device.credential = secret();
      issue(response, device);
    },
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://stand-in');
    const route = `${request.method ?? ''} ${url.pathname}`;
    requests.push(route);
    const handler = routes[route];
    if (handler === undefined) {
      sendJson(response, 404, {});
      return;
    }
    Promise.resolve(handler(request, response, url)).catch(() => {
      if (!response.headersSent) sendJson(response, 400, {});
    });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

  const standIn: StandIn = {
    origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    branding: {
      name: 'stand-in',
      version: '0.0.0',
      portal_title: `${name} Data Platform`,
      brand_name: name,
      desktop: { version: 1, enabled: true, name },
    },
    devices,
    requests,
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

/** Reads a body that a form on another page cannot send. */
async function readJson(request: IncomingMessage): Promise<Record<string, string>> {
  if (request.headers['content-type'] !== 'application/json') throw new Error('not JSON');
  return JSON.parse(await text(request)) as Record<string, string>;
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
