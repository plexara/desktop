import type { App, Session, WebContents } from 'electron';

/** Refuses downloads and every permission, such as camera, location and USB devices. */
function confineSession(session: Session): void {
  session.setPermissionRequestHandler((_contents, _permission, answer) => {
    answer(false);
  });
  session.setPermissionCheckHandler(() => false);
  session.setDevicePermissionHandler(() => false);
  session.on('will-download', (event) => {
    event.preventDefault();
  });
}

/** Keeps a page at the address it was loaded from: no navigation, redirect, window or `<webview>`. */
function confinePage(contents: WebContents): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-frame-navigate', (event) => {
    event.preventDefault();
  });
  contents.on('will-redirect', (event) => {
    event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
}

/**
 * Applies both to everything the app creates from now on, so that a page added later starts with
 * nothing and has to be given what it needs.
 */
export function confineEverything(app: App): void {
  app.on('session-created', confineSession);
  app.on('web-contents-created', (_event, contents) => {
    confinePage(contents);
  });
}
