/**
 * What the app gives the page of a portal, and the messages behind it. The contract is that of
 * txn2/mcp-data-platform#3720, in its version 1.
 */

export interface PortalAlert {
  /** The same alert again is not shown again, and a changed one takes the place of the first. */
  id: string;
  title: string;
  body: string;
  /** The page of the portal that a click opens. */
  path: string;
}

/** `window.plexaraDesktop`. */
export interface PlexaraDesktop {
  readonly version: 1;
  /** Gets a new session cookie. False when there is none to get. */
  renewSession(): Promise<boolean>;
  /** Signs in again, with the browser when that is needed. */
  signIn(): void;
  /** The number on the tab and on the icon of the app. */
  setUnread(count: number): void;
  notify(alert: PortalAlert): void;
  /** Called with the path of a notification that was clicked. The last callback counts. */
  onOpen(callback: (path: string) => void): void;
}

export const portalHome = '/portal/';

/** Under `/portal/`, and no pages of the portal: the sign-in, public shares and stored files. */
const besidePortal = new Set(['auth', 'view', 'refs']);

/**
 * Whether a path is one of the pages that get it. Everything else on the origin of a system does
 * not, and no notification opens it.
 */
export function isPortalPage(pathname: string): boolean {
  if (!pathname.startsWith(portalHome)) return false;
  const name = readPath(pathname)?.split('/')[2];
  return name !== undefined && !besidePortal.has(name);
}

/** A path as a server reads it, so that each way to write it counts as the same. */
export function readPath(pathname: string): string | undefined {
  try {
    const path = decodeURIComponent(pathname).replaceAll(/[/\\]+/gu, '/');
    // The path of a parsed address has no steps, so somebody hid these.
    return /\/\.\.?(\/|$)/u.test(path) ? undefined : path;
  } catch {
    return undefined;
  }
}

export const portalChannels = {
  renew: 'portal:renew',
  signIn: 'portal:sign-in',
  unread: 'portal:unread',
  alert: 'portal:alert',
  /** The page has a callback for `open`. */
  listen: 'portal:listen',
  open: 'portal:open',
} as const;

/** The longest texts, in characters. */
export const alertLimits = { id: 200, title: 100, body: 300, path: 2048 } as const satisfies Record<
  keyof PortalAlert,
  number
>;
