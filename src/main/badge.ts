import { app, BrowserWindow, nativeImage } from 'electron';
import type { NativeImage } from 'electron';

/** The numbers from 1 to 9 and a plus sign, three dots wide each and one apart. */
const numbers = [
  '.#..##..##..#.#.###..##.###.###.###....',
  '##....#...#.#.#.#...#.....#.#.#.#.#..#.',
  '.#...#...#..###.##..###..#..###.###.###',
  '.#..#.....#...#...#.#.#..#..#.#...#..#.',
  '###.###.##....#.##..###..#..###.##.....',
];
const side = 32; // 16 pixels on the taskbar, at twice its density
const red = [0x2b, 0x2b, 0xd1, 0xff]; // blue, green, red and opacity, as Windows keeps them
const white = [0xff, 0xff, 0xff, 0xff];
const clear = [0, 0, 0, 0];

/** Shows how much is unread on the icon of the app. Windows has a small picture for it instead. */
export function showBadge(count: number, window: BrowserWindow | undefined): void {
  if (process.platform !== 'win32') {
    app.setBadgeCount(count);
    return;
  }
  for (const other of BrowserWindow.getAllWindows()) {
    // A page can mark every window of the app, and the second ones have no number.
    if (other !== window || count === 0) other.setOverlayIcon(null, '');
    else other.setOverlayIcon(drawBadge(count), `${String(count)} unread`);
  }
}

function drawBadge(count: number): NativeImage {
  const options = { width: side, height: side, scaleFactor: 2 };
  return nativeImage.createFromBitmap(paintBadge(count), options);
}

/** A red disc with a number up to 9, and 9+ above it. More does not fit in 16 pixels. */
export function paintBadge(count: number): Buffer {
  const isMany = count > 9;
  const from = (Math.min(count, 9) - 1) * 4;
  const width = isMany ? 7 : 3;
  const dot = isMany ? 3 : 4;
  const rows = numbers.map((row) => row.slice(from, from + width));
  const left = Math.round((side - width * dot) / 2);
  const top = Math.round((side - rows.length * dot) / 2);
  const middle = (side - 1) / 2;
  const colorAt = (x: number, y: number) => {
    if (rows[Math.floor((y - top) / dot)]?.[Math.floor((x - left) / dot)] === '#') return white;
    return Math.hypot(x - middle, y - middle) <= side / 2 ? red : clear;
  };
  return Buffer.from(
    Array.from({ length: side * side }, (_, place) =>
      colorAt(place % side, Math.floor(place / side)),
    ).flat(),
  );
}
