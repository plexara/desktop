import { describe, expect, it, vi } from 'vitest';

import { answerAppPage, appPageUrl, appScheme } from '../../src/main/app-page.ts';

const read = (name: string) => Promise.resolve(`content of ${name}`);

describe('appScheme', () => {
  it('has the rights of an https page and no exemption from the policy', () => {
    expect(appScheme.privileges).toEqual({ standard: true, secure: true });
  });
});

describe('answerAppPage', () => {
  it('serves the page with a policy that allows its own script and stylesheet and nothing else', async () => {
    const response = await answerAppPage({ method: 'GET', url: appPageUrl }, read);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('content of index.html');
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Security-Policy')?.split('; ')).toEqual([
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ]);
  });

  it('serves the stylesheet as CSS', async () => {
    const response = await answerAppPage(
      { method: 'GET', url: 'plexara-desktop://app/style.css' },
      read,
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('content of style.css');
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

  it('serves its script', async () => {
    const read = vi.fn(() => Promise.resolve('script'));
    const response = await answerAppPage(new Request('plexara-desktop://app/page.js'), read);
    expect(response.headers.get('Content-Type')).toBe('text/javascript; charset=utf-8');
    expect(read).toHaveBeenCalledExactlyOnceWith('page.js');
  });
});
