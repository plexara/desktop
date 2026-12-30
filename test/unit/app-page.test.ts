import { describe, expect, it, vi } from 'vitest';

import { answerAppPage, appPageUrl } from '../../src/main/app-page.ts';

const read = (name: string) => Promise.resolve(`content of ${name}`);

describe('answerAppPage', () => {
  it('serves the page with a policy that allows no script and no other source', async () => {
    const response = await answerAppPage({ method: 'GET', url: appPageUrl }, read);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('content of index.html');
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const policy = response.headers.get('Content-Security-Policy');
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toContain('script-src');
    expect(policy).not.toContain('unsafe');
  });

  it('serves the stylesheet as CSS', async () => {
    const response = await answerAppPage(
      { method: 'GET', url: 'plexara-desktop://app/style.css' },
      read,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/css; charset=utf-8');
  });

  it.each([
    'plexara-desktop://app/',
    'plexara-desktop://app/main.js',
    'plexara-desktop://app/../main.js',
    'plexara-desktop://app/%2e%2e/main.js',
    'plexara-desktop://app/..%5cmain.js',
    'plexara-desktop://app//etc/passwd',
    'plexara-desktop://app/index.html?x=1',
    'plexara-desktop://app/constructor',
    'plexara-desktop://other/index.html',
    'plexara-desktop://user@app/index.html',
    'https://app/index.html',
    'not an address',
    '',
  ])('reads nothing for %j', async (url) => {
    const spy = vi.fn(read);

    const response = await answerAppPage({ method: 'GET', url }, spy);

    expect(response.status).toBe(404);
    expect(spy).not.toHaveBeenCalled();
  });

  it('answers only GET', async () => {
    const response = await answerAppPage({ method: 'POST', url: appPageUrl }, read);

    expect(response.status).toBe(404);
  });
});
