import { request } from 'node:http';

import { expect, it, onTestFinished } from 'vitest';

import { startStandIn } from '../stand-in/server.ts';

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
