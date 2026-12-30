import type { App, Session, WebContents } from 'electron';

/** Refuses every permission a page can ask for, such as camera, location and USB devices. */
export function refusePermissions(session: Session): void {
  session.setPermissionRequestHandler((_contents, _permission, answer) => {
    answer(false);
  });
  session.setPermissionCheckHandler(() => false);
  session.setDevicePermissionHandler(() => false);
}

/** Keeps a page where it was loaded: no navigation, no new windows and no `<webview>`. */
export function refuseNavigation(contents: WebContents): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-frame-navigate', (event) => {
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
  app.on('session-created', refusePermissions);
  app.on('web-contents-created', (_event, contents) => {
    refuseNavigation(contents);
  });
}
