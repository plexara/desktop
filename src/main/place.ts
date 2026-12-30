import type { Rectangle } from 'electron';

import { isObject, readObject } from './json.ts';

export const smallest = { width: 640, height: 420 };
const usual = { width: 1200, height: 800 };
const grip = 80;

/**
 * Where to put the window: where it was, if enough of its top is on a screen to take hold of, and
 * otherwise at its size in the middle of the main one.
 */
export function readPlace(
  text: string | undefined,
  screens: readonly Rectangle[],
): Partial<Rectangle> & { isMaximized: boolean } {
  const saved = readObject(text ?? '');
  const bounds = saved?.['bounds'];
  const isMaximized = saved?.['isMaximized'] === true;
  if (!isRectangle(bounds)) return { ...usual, isMaximized };
  const size = {
    width: Math.max(bounds.width, smallest.width),
    height: Math.max(bounds.height, smallest.height),
  };
  const isWithinReach = screens.some(
    (screen) =>
      bounds.x + size.width - grip >= screen.x &&
      bounds.x + grip <= screen.x + screen.width &&
      bounds.y >= screen.y &&
      bounds.y + grip <= screen.y + screen.height,
  );
  return isWithinReach
    ? { x: bounds.x, y: bounds.y, ...size, isMaximized }
    : { ...size, isMaximized };
}

function isRectangle(value: unknown): value is Rectangle {
  return (
    isObject(value) && ['x', 'y', 'width', 'height'].every((key) => Number.isInteger(value[key]))
  );
}
