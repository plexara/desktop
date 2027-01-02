import type { App, Session, WebContents, WindowOpenHandlerResponse } from 'electron';

/** What the page of a system asked for that the app decides on. */
export interface SystemPage {
  readonly origin: string;
  /** A page of the system is about to open in its place. Answers whether it may. */
  mayOpen(url: URL): boolean;
  /** An address that is not of the system. */
  openOutside(address: string): void;
  /** A link that asks for a new tab, to a page of the system. */
  openLink(url: URL): void;
  /** The person held a key for a new window, or the page asks for one: gives it. */
  openWindow(): WindowOpenHandlerResponse;
}

const origins = new WeakMap<Session, string>();
const pages = new WeakMap<WebContents, SystemPage>();

/** What a frame may load. A report in a page can hold frames of its own, as in a browser. */
const inFrames = new Set(['https:', 'http:', 'about:', 'blob:', 'data:']);

/** What the portal uses: Copy, and showing a report on the whole screen. */
const permissions = new Set(['clipboard-sanitized-write', 'fullscreen']);

/** Lets the pages of one system use the few permissions there are, and save files. */
export function permitSession(session: Session, origin: string): void {
  origins.set(session, origin);
}

/** Lets a page stay on its system, and hands everything else to `page`. */
export function permitPage(contents: WebContents, page: SystemPage): void {
  pages.set(contents, page);
}

/**
 * Everything the app creates starts with nothing: no permission, download, navigation, redirect,
 * window or `<webview>`. What a system gets is given to its session and its page by name.
 */
export function confineEverything(app: App): void {
  app.on('session-created', confineSession);
  // Otherwise the first one of the computer goes to whoever asks, and says who the person is.
  app.on('select-client-certificate', (event, _contents, _url, _list, choose) => {
    event.preventDefault();
    choose();
  });
  app.on('web-contents-created', (_event, contents) => {
    confinePage(contents);
  });
}

function confineSession(session: Session): void {
  const isPermitted = (permission: string, requester: string | undefined) =>
    permissions.has(permission) &&
    origins.has(session) &&
    originOf(requester ?? '') === origins.get(session);

  session.setPermissionRequestHandler((_contents, permission, answer, details) => {
    answer(isPermitted(permission, details.requestingUrl));
  });
  session.setPermissionCheckHandler((_contents, permission, requester) =>
    isPermitted(permission, requester),
  );
  session.setDevicePermissionHandler(() => false);
  // Elsewhere Chromium gets its dictionaries from a server that has nothing to do with the app.
  session.setSpellCheckerEnabled(process.platform === 'darwin');
  // Without a path the app sets, Electron asks the person where to save.
  session.on('will-download', (event) => {
    if (!origins.has(session)) event.preventDefault();
  });
}

function confinePage(contents: WebContents): void {
  const leave = (event: Electron.Event<{ url: string; isMainFrame: boolean }>) => {
    if (!mayNavigate(pages.get(contents), event.url, event.isMainFrame)) event.preventDefault();
  };
  contents.on('will-frame-navigate', leave);
  contents.on('will-redirect', leave);
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url, disposition, postBody }) => {
    const page = pages.get(contents);
    if (page === undefined || originOf(url) !== page.origin) page?.openOutside(url);
    // A form that is sent to a new tab has more than an address.
    else if (disposition !== 'foreground-tab' || postBody) return page.openWindow();
    else page.openLink(new URL(url));
    return { action: 'deny' };
  });
}

function mayNavigate(page: SystemPage | undefined, address: string, isMainFrame: boolean): boolean {
  const url = URL.parse(address);
  if (page === undefined || url === null) return false;
  if (!isMainFrame) return inFrames.has(url.protocol);
  if (originOf(address) === page.origin) return page.mayOpen(url);
  page.openOutside(address);
  return false;
}

/** The origin of a web address. A `blob:` has the origin of its maker and is not a page to go to. */
function originOf(address: string): string | undefined {
  const url = URL.parse(address);
  return url?.protocol === 'https:' || url?.protocol === 'http:' ? url.origin : undefined;
}
