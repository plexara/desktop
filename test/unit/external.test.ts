import { expect, it, vi } from 'vitest';

import { openOutside } from '../../src/main/external.ts';

it.each([
  ['https://example.com/a?b=c', 'https://example.com/a?b=c'],
  ['http://example.com', 'http://example.com/'],
  ['mailto:ana@example.com', 'mailto:ana@example.com'],
])('opens %s', async (address, opened) => {
  const open = vi.fn(() => Promise.resolve());

  expect(await openOutside(address, open)).toBe(true);
  expect(open).toHaveBeenCalledExactlyOnceWith(opened);
});

it.each([
  'file:///Applications/Calculator.app',
  'javascript:alert(1)',
  'data:text/html,x',
  'smb://server/share',
  'ms-msdt:/id',
  'plexara://connect?v=1',
  'plexara-desktop://app/index.html',
  '\\\\server\\share',
  '/portal/',
  '',
])('does not open %j', async (address) => {
  const open = vi.fn(() => Promise.resolve());

  expect(await openOutside(address, open)).toBe(false);
  expect(open).not.toHaveBeenCalled();
});
