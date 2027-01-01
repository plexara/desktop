import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { SignIn } from '../../src/main/sign-in.ts';
import type { SignInOptions } from '../../src/main/sign-in.ts';
import { startStandIn } from '../stand-in/server.ts';
import type { StandIn } from '../stand-in/server.ts';

let acme: StandIn;
let stored: string | undefined;

beforeEach(async () => {
  acme = await startStandIn();
  stored = undefined;
  onTestFinished(() => acme.close());
});

function createSignIn(options: Partial<SignInOptions> = {}) {
  return new SignIn({
    origin: acme.origin,
    device: 'Ana’s laptop',
    credential: {
      get: () => stored,
      set: (credential) => {
        stored = credential;
        return Promise.resolve();
      },
      delete: () => {
        stored = undefined;
        return Promise.resolve();
      },
    },
    fetch: (address, init) => fetch(address, init),
    ...options,
  });
}

/** The browser's part. Gives the state and the code of the link it ends with. */
async function confirm(address: string) {
  const page = await (await fetch(address)).text();
  const answer = await fetch(`${acme.origin}/portal/auth/desktop/confirm`, {
    method: 'POST',
    body: new URLSearchParams({ start: /value="([\w-]+)"/.exec(page)?.[1] ?? '' }),
    redirect: 'manual',
  });
  const link = new URL(answer.headers.get('location') ?? '');
  return { state: link.searchParams.get('state') ?? '', code: link.searchParams.get('code') ?? '' };
}

/** Keeps the cookie, as the storage of a system does. */
function fetchWithCookies(): SignInOptions['fetch'] {
  let cookie = '';
  return async (address, init) => {
    const request = new Request(address, init);
    request.headers.set('cookie', cookie);
    const answer = await fetch(request);
    cookie = answer.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return answer;
  };
}

describe('SignIn', () => {
  it('signs in with the code of the browser, and names this computer', async () => {
    const signIn = createSignIn();
    expect(signIn.isSignedIn).toBe(false);
    const { state, code } = await confirm(signIn.start());
    expect(signIn.expects(state)).toBe(true);
    expect(await signIn.finish(code)).toBe('done');
    expect(signIn.isSignedIn).toBe(true);
    const [device] = acme.devices;
    expect(device).toMatchObject({ name: 'Ana’s laptop', credential: stored });
    expect(signIn.expects(state)).toBe(false); // a state works once
    expect(await signIn.finish(code)).toBe('refused');
  });

  it('gives the browser a challenge and never the verifier', () => {
    const first = new URL(createSignIn().start());
    const second = new URL(createSignIn().start());
    expect(first.pathname).toBe('/portal/auth/desktop');
    expect([...first.searchParams.keys()]).toEqual(['state', 'code_challenge', 'device']);
    for (const name of ['state', 'code_challenge']) {
      expect(first.searchParams.get(name)).toMatch(/^[\w-]{43}$/);
      expect(first.searchParams.get(name)).not.toBe(second.searchParams.get(name));
    }
  });

  it('expects only the sign-in begun last, for 15 minutes', () => {
    let now = 1000;
    const signIn = createSignIn({ now: () => now });
    const stateOf = (address: string) => new URL(address).searchParams.get('state') ?? '';
    expect(signIn.expects('')).toBe(false);
    const first = stateOf(signIn.start());
    const second = stateOf(signIn.start());
    expect([signIn.expects(first), signIn.expects(second)]).toEqual([false, true]);
    now += 15 * 60_000 - 1;
    expect(signIn.expects(second)).toBe(true);
    now += 1;
    expect(signIn.expects(second)).toBe(false);
    const third = stateOf(signIn.start());
    signIn.cancel();
    expect(signIn.expects(third)).toBe(false);
  });

  it('does not sign in with a code that another began', async () => {
    const { code } = await confirm(createSignIn().start());
    const signIn = createSignIn();
    signIn.start();
    expect(await signIn.finish(code)).toBe('refused');
    expect(stored).toBeUndefined();
  });

  it('replaces the credential at each renewal, and shares one that runs', async () => {
    const signIn = createSignIn();
    await signIn.finish((await confirm(signIn.start())).code);
    const first = stored;
    const calls = [signIn.renew(), signIn.renew(), signIn.renew()];
    expect(await Promise.all(calls)).toEqual(['done', 'done', 'done']);
    expect(acme.requests.filter((request) => request.endsWith('/renew'))).toHaveLength(1);
    expect(stored).not.toBe(first);
    expect(await signIn.renew()).toBe('done');
    expect(acme.requests.filter((request) => request.endsWith('/renew'))).toHaveLength(2);
  });

  it('forgets a credential that the system refuses', async () => {
    stored = 'removed';
    expect(await createSignIn().renew()).toBe('refused');
    expect(stored).toBeUndefined();
    expect(await createSignIn().renew()).toBe('refused');
    expect(acme.requests).toHaveLength(1); // nothing is asked without one
  });

  it('keeps the credential when the system does not answer as it should', async () => {
    const answers: [string, () => Promise<Response>][] = [
      ['unreachable', () => Promise.reject(new Error('net::ERR_CONNECTION_REFUSED'))],
      ['insecure', () => Promise.reject(new Error('net::ERR_CERT_DATE_INVALID'))],
      ['unreachable', () => Promise.resolve(Response.json({ credential: 'x' }, { status: 503 }))],
      ['unreachable', () => Promise.resolve(new Response('<html>'))],
      ['unreachable', () => Promise.resolve(Response.json(null))],
      ['unreachable', () => Promise.resolve(Response.json({ credential: 7 }))],
      ['unreachable', () => Promise.resolve(Response.json({ credential: '' }))],
      ['unreachable', () => Promise.resolve(Response.json({ credential: 'x'.repeat(65_536) }))],
    ];
    for (const [outcome, answer] of answers) {
      stored = 'kept';
      expect(await createSignIn({ fetch: answer }).renew()).toBe(outcome);
      expect(stored).toBe('kept');
    }
  });

  it('asks in a way that a form on another page cannot, and follows nothing', async () => {
    stored = 'one';
    const fetch = vi.fn(() => Promise.resolve(Response.json({ credential: 'two' })));
    await createSignIn({ fetch }).renew();
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `${acme.origin}/portal/auth/desktop/renew`,
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Plexara-Desktop': '1' },
        body: '{"credential":"one"}',
        credentials: 'include',
        redirect: 'error',
      }),
    );
  });

  it('stays signed in when the credential could not be written', async () => {
    const credential = {
      get: () => 'one',
      set: () => Promise.reject(new Error('ENOSPC')),
      delete: () => Promise.resolve(),
    };
    const fetch = () => Promise.resolve(Response.json({ credential: 'two' }));
    expect(await createSignIn({ credential, fetch }).renew()).toBe('done');
  });

  it('ends the sign-in at the system, also when its cookie has ended', async () => {
    for (const hasCookie of [true, false]) {
      const signIn = createSignIn({ fetch: fetchWithCookies() });
      await signIn.finish((await confirm(signIn.start())).code);
      expect(acme.devices.size).toBe(1);
      if (!hasCookie) acme.expireCookies();
      acme.requests.length = 0;
      await signIn.end();
      expect(acme.requests).toEqual(['POST /portal/auth/desktop/end']);
      expect(acme.devices.size).toBe(0);
      expect(stored).toBeUndefined();
    }
  });

  it('gives the credential to its system only, and follows nothing', async () => {
    stored = 'one';
    const fetch = vi.fn<SignInOptions['fetch']>(() =>
      Promise.resolve(new Response(null, { status: 204 })),
    );
    await createSignIn({ fetch }).end();
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `${acme.origin}/portal/auth/desktop/end`,
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Plexara-Desktop': '1' },
        body: '{"credential":"one"}',
        redirect: 'error',
      }),
    );
    expect(stored).toBeUndefined();
  });

  it('signs out with the cookie when the system does not say that it knows', async () => {
    acme.routes['POST /portal/auth/desktop/end'] = (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html>');
    };
    const signIn = createSignIn({ fetch: fetchWithCookies() });
    await signIn.finish((await confirm(signIn.start())).code);
    acme.requests.length = 0;
    await signIn.end();
    expect(acme.requests).toEqual(['POST /portal/auth/desktop/end', 'GET /portal/auth/logout']);
    expect(acme.devices.size).toBe(0);
    expect(stored).toBeUndefined();
  });

  it.each([200, 202, 401, 404, 429, 503])('does not take %i for a sign-out', async (status) => {
    stored = 'one';
    const fetch = vi.fn<SignInOptions['fetch']>(() =>
      Promise.resolve(new Response(null, { status })),
    );
    await createSignIn({ fetch }).end();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith(
      `${acme.origin}/portal/auth/logout`,
      expect.objectContaining({ credentials: 'include', redirect: 'error' }),
    );
    expect(stored).toBeUndefined();
  });

  it('signs out here also when the system cannot be told', async () => {
    stored = 'one';
    const fetch = vi.fn<SignInOptions['fetch']>(() => Promise.reject(new Error('net::ERR_FAILED')));
    const signIn = createSignIn({ fetch });
    const state = new URL(signIn.start()).searchParams.get('state') ?? '';
    await signIn.end();
    expect(fetch.mock.calls.map(([address]) => new URL(address).pathname)).toEqual([
      '/portal/auth/desktop/end',
      '/portal/auth/logout',
    ]);
    expect(stored).toBeUndefined();
    expect(signIn.expects(state)).toBe(false);
    await signIn.end();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not bring a sign-in back with a renewal that was running', async () => {
    stored = 'one';
    const signIn = createSignIn({
      fetch: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return Response.json({ credential: 'two' });
      },
    });
    const renewal = signIn.renew();
    await signIn.end();
    expect(await renewal).toBe('done');
    expect(stored).toBeUndefined();
  });

  it('goes on after a store that failed', async () => {
    let isBroken = true;
    stored = 'one';
    const signIn = createSignIn({
      credential: {
        get: () => stored,
        set: () => Promise.resolve(),
        delete: () => (isBroken ? Promise.reject(new Error('EIO')) : Promise.resolve()),
      },
    });
    expect(await signIn.renew()).toBe('refused');
    await signIn.end();
    isBroken = false;
    expect(await signIn.renew()).toBe('refused');
  });
});
