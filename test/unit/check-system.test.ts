import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkSystem } from '../../src/main/check-system.ts';
import { startStandIn } from '../stand-in/server.ts';
import type { StandIn } from '../stand-in/server.ts';

const answer =
  (body: string, status = 200) =>
  () =>
    Promise.resolve(new Response(body, { status }));
const origin = 'https://data.example.com';

describe('checkSystem', () => {
  let standIn: StandIn;
  beforeEach(async () => {
    standIn = await startStandIn();
  });
  afterEach(async () => {
    await standIn.close();
  });

  it('finds a system that is ready', async () => {
    expect(await checkSystem(standIn.origin, fetch)).toBe('ready');
    expect(standIn.requests).toEqual(['GET /api/v1/admin/public/branding']);
  });

  it.each([
    ['too-old', { portal_title: 'ACME' }],
    ['too-old', { portal_title: 'ACME', desktop: {} }],
    ['off', { portal_title: 'ACME', desktop: { version: 1, enabled: false } }],
    ['ready', { portal_title: 'ACME', desktop: { version: 2, enabled: true } }],
    ['not-plexara', { title: 'Something else' }],
    ['not-plexara', null],
  ])('says %s for %j', async (expected, branding) => {
    standIn.branding = branding;

    expect(await checkSystem(standIn.origin, fetch)).toBe(expected);
  });

  it('says that a system that does not answer is unreachable', async () => {
    await standIn.close();

    expect(await checkSystem(standIn.origin, fetch)).toBe('unreachable');
  });

  it.each([
    [404, 'not-plexara'],
    [500, 'not-plexara'],
    [501, 'not-plexara'],
    [502, 'unreachable'],
    [504, 'unreachable'],
    [505, 'not-plexara'],
  ])('reads status %i as %s', async (status, expected) => {
    const body = JSON.stringify({ portal_title: 'ACME', desktop: { version: 1, enabled: true } });
    expect(await checkSystem(origin, answer(body, status))).toBe(expected);
  });

  it('says that a page is not Plexara', async () => {
    expect(await checkSystem(origin, answer('<!doctype html>'))).toBe('not-plexara');
    expect(await checkSystem(origin, () => Promise.resolve(new Response(null)))).toBe(
      'not-plexara',
    );
  });

  it('says that a certificate is not trusted', async () => {
    const refuse = () => Promise.reject(new Error('net::ERR_CERT_AUTHORITY_INVALID'));

    expect(await checkSystem(origin, refuse)).toBe('insecure');
  });

  it('reads an answer up to the limit', async () => {
    const body = JSON.stringify({ portal_title: 'ACME', desktop: { version: 1, enabled: true } });
    const limit = 64 * 1024;
    expect(await checkSystem(origin, answer(body.padEnd(limit)))).toBe('ready');
    expect(await checkSystem(origin, answer(body.padEnd(limit + 1)))).toBe('not-plexara');
  });

  it('stops reading an answer that is too long', async () => {
    const chunk = new TextEncoder().encode(' '.repeat(16 * 1024));
    const pull = vi.fn((controller: ReadableStreamDefaultController) => {
      controller.enqueue(chunk);
    });

    const check = await checkSystem(origin, () =>
      Promise.resolve(new Response(new ReadableStream({ pull }))),
    );

    expect(check).toBe('not-plexara');
    expect(pull.mock.calls.length).toBeLessThan(10);
  });

  it('sends no cookies, follows no redirect and does not wait for ever', async () => {
    const spy = vi.fn(answer('{}'));

    await checkSystem(origin, spy);

    expect(spy).toHaveBeenCalledExactlyOnceWith(`${origin}/api/v1/admin/public/branding`, {
      credentials: 'omit',
      redirect: 'error',
      signal: expect.any(AbortSignal) as AbortSignal,
    });
  });
});
