import { describe, expect, it } from 'vitest';

import { readPlace } from '../../src/main/place.ts';

const screen = { x: 0, y: 25, width: 1000, height: 700 };
const second = { x: 1000, y: 0, width: 800, height: 600 };
const save = (x: number, y: number, width = 700, height = 500, isMaximized = false) =>
  JSON.stringify({ bounds: { x, y, width, height }, isMaximized });

describe('readPlace', () => {
  it.each([
    undefined,
    '',
    'not JSON',
    '{}',
    '{"bounds":null}',
    '{"bounds":{"x":1,"y":1,"width":700}}',
    '{"bounds":{"x":1,"y":1.5,"width":700,"height":500}}',
    '{"bounds":{"x":"1","y":1,"width":700,"height":500},"isMaximized":"yes"}',
  ])('gives the usual size for %s', (text) => {
    expect(readPlace(text, [screen])).toEqual({ width: 1200, height: 800, isMaximized: false });
  });

  it('puts the window where it was', () => {
    const size = { width: 700, height: 500 };
    expect(readPlace(save(10, 30), [screen])).toEqual({
      x: 10,
      y: 30,
      ...size,
      isMaximized: false,
    });
    expect(readPlace(save(1100, 0, 700, 500, true), [screen, second])).toEqual({
      x: 1100,
      y: 0,
      ...size,
      isMaximized: true,
    });
  });

  it.each([
    [-620, 25, true],
    [-621, 25, false],
    [920, 25, true],
    [921, 25, false],
    [0, 24, false],
    [0, 645, true],
    [0, 646, false],
  ])('at %i, %i within reach is %s', (x, y, isWithinReach) => {
    expect('x' in readPlace(save(x, y), [screen])).toBe(isWithinReach);
  });

  it('keeps the size when the screen is gone, but not one that is too small', () => {
    expect(readPlace(save(5000, 5000), [screen])).toEqual({
      width: 700,
      height: 500,
      isMaximized: false,
    });
    expect(readPlace(save(10, 30, 1, 1), [screen])).toMatchObject({ width: 640, height: 420 });
  });
});
