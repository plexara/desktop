/**
 * The sign-in window of `npm run try` for a real portal, in a program of its own. It gives the
 * cookies of the portal to the program that started it, and keeps nothing on the disk.
 */
import { app, BrowserWindow, session } from 'electron';

const origin = process.argv.at(-1) ?? '';

app.on('window-all-closed', () => {
  app.quit();
});
// Not awaited here: Electron is not ready before this module has ended.
void app.whenReady().then(async () => {
  const own = session.fromPartition('sign-in');
  const window = new BrowserWindow({
    width: 560,
    height: 760,
    title: 'Sign in',
    webPreferences: { session: own, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.webContents.on('did-navigate', (_event, address) => {
    const { origin: at, pathname } = new URL(address);
    if (at !== origin || pathname.startsWith('/portal/auth/')) return;
    void own.cookies.get({ url: `${origin}/portal/` }).then((cookies) => {
      process.send?.(cookies.map(({ name, value }) => `${name}=${value}`));
      app.quit();
    });
  });
  await window.loadURL(`${origin}/portal/auth/login?return_to=%2Fportal%2F`).catch(() => undefined);
});
