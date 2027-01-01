import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';

import {
  alertLimits,
  isPortalPage,
  portalChannels,
  portalHome,
  readPath,
} from '../shared/portal.ts';
import type { PortalAlert } from '../shared/portal.ts';
import { isObject } from './json.ts';
import { cleanText, isVisible } from './text.ts';

/** What the page of a portal can ask for. The page is the one that is listened to, and no other. */
export interface PortalPage {
  readonly origin: string;
  /** Whether the page still counts. One that is ending does not. */
  isCurrent(): boolean;
  renewSession(): Promise<boolean>;
  /** `isPressed` says that the person pressed something in the page a moment ago. */
  signIn(isPressed: boolean): void;
  setUnread(count: number): void;
  notify(alert: PortalAlert): void;
  /** The page takes the paths of notifications from now on. */
  listen(): void;
}

const maxCount = 9999;

/**
 * Listens to one page. A message counts only from its top frame, at the exact origin of its system
 * and on a page of the portal, whatever the preload in the page did or did not check.
 */
export function hearPortal(contents: WebContents, page: PortalPage): void {
  const isPortal = ({ senderFrame }: IpcMainEvent | IpcMainInvokeEvent) => {
    if (senderFrame === null || senderFrame !== contents.mainFrame) return false;
    // A page in a sandbox has the address of the portal, and another origin.
    if (senderFrame.origin !== page.origin || !page.isCurrent()) return false;
    const url = URL.parse(senderFrame.url);
    return url?.origin === page.origin && isPortalPage(url.pathname);
  };
  const on = (channel: string, act: (value: unknown) => void) => {
    contents.ipc.on(channel, (event, value: unknown) => {
      if (isPortal(event)) act(value);
    });
  };
  contents.ipc.handle(portalChannels.renew, (event) => isPortal(event) && page.renewSession());
  on(portalChannels.signIn, (isPressed) => {
    page.signIn(isPressed === true);
  });
  on(portalChannels.unread, (value) => {
    const count = readCount(value);
    if (count !== undefined) page.setUnread(count);
  });
  on(portalChannels.alert, (value) => {
    const alert = readAlert(value, page.origin);
    if (alert !== undefined) page.notify(alert);
  });
  on(portalChannels.listen, () => {
    page.listen();
  });
}

export function readCount(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return undefined;
  return Math.min(value, maxCount);
}

export function readAlert(value: unknown, origin: string): PortalAlert | undefined {
  if (!isObject(value)) return undefined;
  const { title, body } = value;
  if (typeof title !== 'string' || typeof body !== 'string') return undefined;
  // Texts are cut. An id or a path that is cut would be another one.
  const id = readWhole(value['id'], alertLimits.id);
  const path = readAlertPath(readWhole(value['path'], alertLimits.path) ?? '', origin);
  const shown = cleanText(title, alertLimits.title);
  if (id === undefined || path === undefined || !isVisible(shown)) return undefined;
  return { id, title: shown, body: cleanText(body, alertLimits.body), path };
}

function readWhole(value: unknown, limit: number): string | undefined {
  return typeof value === 'string' && value !== '' && value.length <= limit ? value : undefined;
}

/** An alert about a share or a stored file is shown too. It opens the portal, and not that page. */
function readAlertPath(path: string, origin: string): string | undefined {
  const url = URL.parse(path, origin);
  if (url?.origin !== origin) return undefined;
  const isBeside = readPath(url.pathname)?.startsWith(portalHome) === true;
  return readPortalPath(path, origin) ?? (isBeside ? portalHome : undefined);
}

/** The path of a page of the portal, or nothing when it leads anywhere else. */
export function readPortalPath(path: string, origin: string): string | undefined {
  const url = URL.parse(path, origin);
  if (url?.origin !== origin || !isPortalPage(url.pathname)) return undefined;
  return url.pathname + url.search + url.hash;
}
