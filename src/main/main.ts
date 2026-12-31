import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { app, BrowserWindow, Menu, protocol } from 'electron';

import { answerAppPage, appPageUrl, appScheme } from './app-page.ts';
import { confineEverything } from './confine.ts';

const pageDirectory = join(import.meta.dirname, 'page');

let window: BrowserWindow | undefined;

function showWindow(): void {
  if (window !== undefined) {
    if (window.isMinimized()) window.restore();
    window.focus();
    return;
  }
  window = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 480,
    minHeight: 320,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.on('closed', () => {
    window = undefined;
  });
  void window.loadURL(appPageUrl);
}

function setMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      { role: 'fileMenu' },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ]),
  );
}

if (app.requestSingleInstanceLock()) {
  app.enableSandbox();
  protocol.registerSchemesAsPrivileged([appScheme]);
  confineEverything(app);

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  void app.whenReady().then(() => {
    protocol.handle(appScheme.scheme, (request) =>
      answerAppPage(request, (name) => readFile(join(pageDirectory, name), 'utf8')),
    );
    setMenu();
    showWindow();
    // Not earlier: both can come before the app is able to open a window.
    app.on('second-instance', showWindow);
    app.on('activate', showWindow);
  });
} else {
  app.quit();
}
