import { randomUUID } from 'node:crypto';

import { session, WebContentsView } from 'electron';

import { answerLogo, appScheme } from './app-page.ts';
import type { Logo } from './branding.ts';
import { killPage } from './page-end.ts';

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
  const { webContents } = new WebContentsView({
    webPreferences: {
      session: own,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      disableDialogs: true,
    },
  });
  const done = webContents.loadURL(page).then(() => webContents.executeJavaScript(drawing));
  let timer: NodeJS.Timeout | undefined;
  const tooLate = new Promise((resolve) => (timer = setTimeout(resolve, patience)));
  const drawn: unknown = await Promise.race([done, tooLate]).catch(() => undefined);
  clearTimeout(timer);
  killPage(webContents);
  const bytes = typeof drawn === 'string' ? png.exec(drawn)?.[1] : undefined;
  return bytes === undefined
    ? undefined
    : { type: 'image/png', data: Buffer.from(bytes, 'base64') };
}
