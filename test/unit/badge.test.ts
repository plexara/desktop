import type { BrowserWindow } from 'electron';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { paintBadge, showBadge } from '../../src/main/badge.ts';
import * as electron from './electron.ts';

vi.mock('electron', () => import('./electron.ts'));

beforeEach(() => {
  electron.resetElectron();
});

function show(platform: NodeJS.Platform, count: number, hasWindow = true) {
  vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const window = new electron.BrowserWindow({});
  showBadge(count, hasWindow ? (window as unknown as BrowserWindow) : undefined);
  return window.setOverlayIcon;
}

describe('showBadge', () => {
  it.each(['darwin', 'linux'] as const)('has the system show the number on %s', (platform) => {
    expect(show(platform, 3)).not.toHaveBeenCalled();
    expect(electron.app.setBadgeCount).toHaveBeenCalledExactlyOnceWith(3);
  });

  it('draws a picture on Windows, says what it means, and takes it away', () => {
    expect(show('win32', 3)).toHaveBeenCalledExactlyOnceWith(
      expect.any(electron.FakeImage),
      '3 unread',
    );
    expect(electron.nativeImage.createFromBitmap).toHaveBeenCalledExactlyOnceWith(paintBadge(3), {
      width: 32,
      height: 32,
      scaleFactor: 2,
    });
    expect(show('win32', 0)).toHaveBeenCalledExactlyOnceWith(null, '');
    expect(electron.app.setBadgeCount).not.toHaveBeenCalled();
  });

  it('takes away on Windows what a page set on the other windows', () => {
    const second = new electron.BrowserWindow({});
    for (const hasWindow of [true, false]) {
      second.setOverlayIcon.mockClear();
      show('win32', 3, hasWindow);
      expect(second.setOverlayIcon).toHaveBeenCalledExactlyOnceWith(null, '');
    }
  });
});

describe('paintBadge', () => {
  /** What is on the picture, with a letter for each color. */
  const read = (count: number) => {
    const pixels = paintBadge(count);
    expect(pixels).toHaveLength(32 * 32 * 4);
    const names: Record<string, string> = { '00000000': ' ', '2b2bd1ff': 'r', ffffffff: 'w' };
    return Array.from({ length: 32 }, (_, y) =>
      Array.from({ length: 32 }, (_, x) => {
        const at = (y * 32 + x) * 4;
        return names[pixels.subarray(at, at + 4).toString('hex')] ?? '?';
      }).join(''),
    );
  };

  it('is a red disc with a white number in the middle', () => {
    const rows = read(1);
    const half = [8, 14, 18, 20, 22, 24, 26, 28, 28, 30, 30, 30, 32, 32, 32, 32];
    expect(rows.map((row) => row.trim().length)).toEqual([...half, ...half.toReversed()]);
    const number = rows.slice(6, 26).map((row) => row.slice(10, 22).replaceAll('r', '.'));
    const wide = (row: string) => row.replace(/./g, (mark) => mark.repeat(4));
    expect(number).toEqual(
      ['.w.', 'ww.', '.w.', '.w.', 'www'].flatMap((row) => Array<string>(4).fill(wide(row))),
    );
    const outside = [...rows.slice(0, 6), ...rows.slice(26)].join('');
    expect(outside).not.toContain('w');
  });

  it('has another picture for each number up to 9, and one for all above', () => {
    const all = Array.from({ length: 12 }, (_, place) => read(place + 1).join('\n'));
    expect(new Set(all).size).toBe(10);
    expect(all.slice(10)).toEqual([all[9], all[9]]);
    for (const picture of all) expect(picture).not.toContain('?');
    // 9 and + side by side, three pixels to a dot: 21 wide and 15 high.
    const marks = read(10).flatMap((row, y) => [...row.matchAll(/w/g)].map((it) => [it.index, y]));
    const span = (values: number[]) => [Math.min(...values), Math.max(...values)];
    expect(span(marks.map(([x = 0]) => x))).toEqual([6, 26]);
    expect(span(marks.map(([, y = 0]) => y))).toEqual([9, 23]);
  });
});
