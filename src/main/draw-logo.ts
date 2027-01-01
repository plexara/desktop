import { randomUUID } from 'node:crypto';

import { session, WebContentsView } from 'electron';

import { answerLogo, appScheme } from './app-page.ts';
import type { Logo } from './branding.ts';
import { killPage } from './page-end.ts';

/** Nothing else refers to these views, and a page ends with its view. */
const inUse = new Set<WebContentsView>();
const patience = 5000;
const side = '192'; // three times the largest size on the screen
const png = /^data:image\/png;base64,([A-Za-z\d+/=]{1,2000000})$/;

const page = `${appScheme.scheme}://app/draw`;
const emptyPage = () =>
  new Response('<!doctype html>', {
    headers: {
      'Content-Security-Policy': "default-src 'none'; img-src 'self'",
      'Content-Type': 'text/html',
    },
  });

/** How every PNG begins: its signature, and the length and name of the part with its size. */
const pngStart = Buffer.from('\x89PNG\r\n\x1a\n\0\0\0\rIHDR', 'latin1');

/**
 * An image that took over the page could answer with one that is too large to unpack, or of another
 * type, because Chromium goes by the content.
 */
function isSmallPng(data: Buffer): boolean {
  if (data.length < 24 || !data.subarray(0, 16).equals(pngStart)) return false;
  const largest = Math.max(data.readUInt32BE(16), data.readUInt32BE(20)); // width and height
  return largest <= Number(side);
}

/** Runs in the page. Software draws it, because the other tabs share the graphics process. */
const drawing = `(async () => {
  const image = new Image();
  image.src = '/logo';
  await image.decode();
  const width = image.naturalWidth || ${side};
  const height = image.naturalHeight || ${side};
  const scale = ${side} / Math.max(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
})()`;

/**
 * Turns the logo of a system into a small bitmap, in a page of its own that ends with it. An image
 * can be made so that drawing it never ends, and the tab bar must not be the one that draws it.
 */
export async function drawLogo(logo: Logo): Promise<Logo | undefined> {
  // In memory, of no system, and new each time: pages that share it can share a process, and the end
  // of one would be the end of the other.
  const own = session.fromPartition(`logo-${randomUUID()}`);
  own.protocol.handle(appScheme.scheme, ({ url }) =>
    url === page ? emptyPage() : answerLogo(logo),
  );
  const view = new WebContentsView({
    webPreferences: {
      session: own,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      disableDialogs: true,
    },
  });
  inUse.add(view);
  const { webContents } = view; // the view has none any more when the app ends meanwhile
  const done = webContents.loadURL(page).then(() => webContents.executeJavaScript(drawing));
  let timer: NodeJS.Timeout | undefined;
  const tooLate = new Promise((resolve) => (timer = setTimeout(resolve, patience)));
  const drawn: unknown = await Promise.race([done, tooLate]).catch(() => undefined);
  clearTimeout(timer);
  killPage(webContents);
  inUse.delete(view);
  own.protocol.unhandle(appScheme.scheme); // or the session keeps the image until the app ends
  const bytes = typeof drawn === 'string' ? png.exec(drawn)?.[1] : undefined;
  if (bytes === undefined) return undefined;
  const drawnData = Buffer.from(bytes, 'base64');
  return isSmallPng(drawnData) ? { type: 'image/png', data: drawnData } : undefined;
}
