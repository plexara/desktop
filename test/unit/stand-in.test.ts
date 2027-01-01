import { createServer, request } from 'node:http';
import type { IncomingMessage, RequestOptions } from 'node:http';
import type { AddressInfo } from 'node:net';

import { expect, it, onTestFinished, vi } from 'vitest';

import { startStandIn } from '../stand-in/server.ts';

/** Takes the place of the real portal, which is reached with TLS. */
const portal = vi.hoisted(() => ({ port: 0, asked: [] as RequestOptions[] }));
vi.mock('node:https', () => ({
  request: (options: RequestOptions) => {
    portal.asked.push(options);
    return request({ ...options, hostname: '127.0.0.1', port: portal.port });
  },
}));

/** What `npm run try` has on this computer must not serve the other pages in the browser. */
it('answers only its own page, and goes on after a request it cannot read', async () => {
  const standIn = await startStandIn();
  onTestFinished(() => standIn.close());
  const opened: string[] = [];
  standIn.openLink = (link) => opened.push(link);
  const ask = (path: string, host = new URL(standIn.origin).host) =>
    new Promise<number | undefined>((resolve, reject) => {
      const { port } = new URL(standIn.origin);
      request({ port, path, host: '127.0.0.1', headers: { host } }, (answer) => {
        answer.resume();
        resolve(answer.statusCode);
      })
        .on('error', reject)
        .end();
    });
  expect(await ask('/portal/desktop', 'evil.example.com')).toBe(400);
  expect(await ask('//')).toBe(404);
  expect(await ask('/portal/desktop/open')).toBe(404);
  const open = (body: string) =>
    fetch(`${standIn.origin}/portal/desktop/open`, {
      method: 'POST',
      body: new URLSearchParams(body),
    });
  expect((await open('token=guess')).status).toBe(403);
  expect(opened).toEqual([]);
  const page = await (await fetch(`${standIn.origin}/portal/desktop`)).text();
  expect((await open(`token=${/value="([\w-]+)"/.exec(page)?.[1] ?? ''}`)).status).toBe(200);
  expect(opened).toHaveLength(1);
});

it('stands before a real portal, and passes on only what it knows', async () => {
  const origin = 'https://data.example.com';
  const real = createServer((asked, response) => {
    if (asked.url === '/portal/odd') {
      asked.socket.end('HTTP/1.1 099 Odd\r\n\r\n');
      return;
    }
    response.writeHead(302, {
      Location: `${origin}/portal/next`,
      'Content-Type': 'application/json',
      'Set-Cookie': 'a=1; Domain=example.com; Secure; HttpOnly',
      ETag: '"1"',
      'Strict-Transport-Security': 'max-age=1',
      'X-Unknown': 'x',
    });
    response.end(JSON.stringify([asked.url, asked.headers.host, asked.headers.origin]));
  });
  await new Promise<void>((resolve) => real.listen(0, '127.0.0.1', resolve));
  portal.port = (real.address() as AddressInfo).port;
  const { fetch } = globalThis;
  vi.stubGlobal('fetch', () =>
    Promise.resolve(Response.json({ name: 'real', portal_title: 'Real' })),
  );
  const standIn = await startStandIn('ACME', 0, { origin, signIn: () => Promise.resolve([]) });
  vi.unstubAllGlobals();
  onTestFinished(async () => {
    await standIn.close();
    real.close();
  });
  const ask = (path: string) =>
    new Promise<IncomingMessage>((resolve, reject) => {
      const { port, host } = new URL(standIn.origin);
      request({ port, path, host: '127.0.0.1', headers: { host, origin: standIn.origin } }, resolve)
        .on('error', reject)
        .end();
    });

  const answer = await ask('/portal/page?a=1');
  expect(answer.statusCode).toBe(302);
  expect(answer.headers).toMatchObject({
    location: `${standIn.origin}/portal/next`,
    'set-cookie': ['a=1; HttpOnly'],
    etag: '"1"',
  });
  expect(answer.headers).not.toHaveProperty('strict-transport-security');
  expect(answer.headers).not.toHaveProperty('x-unknown');
  const body = JSON.parse((await answer.toArray()).join('')) as unknown;
  expect(body).toEqual(['/portal/page?a=1', 'data.example.com', origin]);

  // Joined to the address, this path would name another host.
  (await ask('@evil.example.com/')).resume();
  expect(portal.asked.map((it) => it.hostname)).not.toContain('evil.example.com');

  expect((await ask('/portal/odd')).statusCode).toBe(502);
  expect((await fetch(`${standIn.origin}/portal/desktop`)).status).toBe(200); // it goes on
});
