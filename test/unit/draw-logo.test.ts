import { beforeEach, describe, expect, it, vi } from 'vitest';

import { drawLogo } from '../../src/main/draw-logo.ts';
import { resetElectron, sessions, WebContentsView } from './electron.ts';

vi.mock('electron', () => import('./electron.ts'));
beforeEach(() => {
  resetElectron();
  vi.useFakeTimers();
});

/** The beginning of a PNG, which holds its size. */
function png(width: number, height: number): Buffer {
  const data = Buffer.alloc(24);
  data.write('\x89PNG\r\n\x1a\n\0\0\0\rIHDR', 'latin1');
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  return data;
}
const answerWith = (data: Buffer) => `data:image/png;base64,${data.toString('base64')}`;

const logo = { type: 'image/svg+xml', data: Buffer.from('<svg/>') };

/** Begins to draw, in a page that gives `answer`. */
function start(answer: () => Promise<unknown>) {
  const drawing = drawLogo(logo);
  const view = WebContentsView.all[0];
  if (view === undefined) throw new Error('there is no page to draw in');
  view.webContents.executeJavaScript.mockImplementation(answer);
  return { drawing, view, page: view.webContents };
}

describe('drawLogo', () => {
  it('draws in a page of its own, which ends with it', async () => {
    const { drawing, view, page } = start(() => Promise.resolve(answerWith(png(192, 150))));
    expect(await drawing).toEqual({ type: 'image/png', data: png(192, 150) });
    const [[partition, own] = []] = sessions;
    expect(partition).toMatch(/^logo-[\da-f-]{36}$/); // never one of a system, nor kept on the disk
    expect(view.options.webPreferences).toEqual({
      session: own,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      disableDialogs: true,
    });
    expect(page.loadURL).toHaveBeenCalledExactlyOnceWith('plexara-desktop://app/draw');
    expect(page.isDestroyed()).toBe(true);
    expect(own?.protocol.unhandle).toHaveBeenCalledExactlyOnceWith('plexara-desktop');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives its page the image, and nothing else to load', async () => {
    await start(() => Promise.resolve('')).drawing;
    const [own] = sessions.values();
    const [scheme, answer] = own?.protocol.handle.mock.lastCall ?? [];
    expect(scheme).toBe('plexara-desktop');
    const empty = answer?.({ url: 'plexara-desktop://app/draw' });
    expect(await empty?.text()).toBe('<!doctype html>');
    expect(Object.fromEntries(empty?.headers ?? [])).toEqual({
      'content-security-policy': "default-src 'none'; img-src 'self'",
      'content-type': 'text/html',
    });
    const image = answer?.({ url: 'plexara-desktop://app/logo' });
    expect(await image?.text()).toBe('<svg/>');
    expect(image?.headers.get('Content-Type')).toBe('image/svg+xml');
  });

  it.each([
    ['nothing', undefined],
    ['another type', answerWith(png(9, 9)).replace('png', 'svg+xml')],
    ['something before it', `x ${answerWith(png(9, 9))}`],
    ['something after it', `${answerWith(png(9, 9))}"`],
    ['no image', 'data:image/png;base64,'],
    ['less than a size', answerWith(png(9, 9).subarray(0, 23))],
    ['a GIF', answerWith(Buffer.concat([Buffer.from('GIF89a'), png(9, 9).subarray(6)]))],
    ['a PNG that begins with something else', answerWith(Buffer.from(png(9, 9)).fill('x', 12, 16))],
    ['a wide image', answerWith(png(193, 1))],
    ['a high image', answerWith(png(1, 193))],
    ['too much', `data:image/png;base64,${'a'.repeat(2_000_001)}`],
  ])('takes no answer with %s', async (_case, answer) => {
    expect(await start(() => Promise.resolve(answer)).drawing).toBeUndefined();
  });

  it('stops without an error when the app ends meanwhile', async () => {
    const { drawing, view, page } = start(() => Promise.reject(new Error('disposed')));
    page.close();
    Object.assign(view, { webContents: undefined }); // as Electron does
    expect(await drawing).toBeUndefined();
  });

  it('gives up on an image that cannot be drawn, or never ends', async () => {
    const broken = start(() => Promise.reject(new Error('EncodingError')));
    expect(await broken.drawing).toBeUndefined();
    expect(broken.page.isDestroyed()).toBe(true);
    WebContentsView.all.length = 0;
    const endless = start(() => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(4999);
    expect(endless.page.isDestroyed()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await endless.drawing).toBeUndefined();
    expect(endless.page.forcefullyCrashRenderer).toHaveBeenCalledOnce();
  });
});
