/**
 * The sign-in window of `npm run try` for a real portal, in a program of its own. It gives the
 * cookies of the portal to the program that started it, and keeps nothing on the disk.
 */
import { once } from 'node:events';
import { connect } from 'node:net';

import { app, BrowserWindow, session } from 'electron';

const [origin = '', path = ''] = process.argv.slice(-2);

app.on('window-all-closed', () => {
  app.quit();
});
// Not awaited here: Electron is not ready before this module has ended.
void app.whenReady().then(async () => {
  // It stays open until this program ends, which tells the other one that it did.
  const starter = connect(path);
  starter.on('error', () => undefined); // it closes after that
  starter.once('close', () => {
    app.quit(); // nobody waits for the cookies any more
  });
  await once(starter, 'connect');
  const own = session.fromPartition('sign-in');
  own.setPermissionRequestHandler((_contents, _permission, answer) => {
    answer(false);
  });
  const window = new BrowserWindow({
    width: 560,
    height: 760,
    title: 'Sign in',
    webPreferences: { session: own, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  /** Only of a person who is signed in. A page before that has cookies too. */
  let isGiven = false;
  const giveCookies = async () => {
    if (!(await own.fetch(`${origin}/api/v1/portal/me`, { credentials: 'include' })).ok) return;
    const cookies = await own.cookies.get({ url: `${origin}/portal/` });
    if (isGiven) return;
    isGiven = true;
    starter.write(JSON.stringify(cookies.map(({ name, value }) => `${name}=${value}`)), () => {
      app.quit();
    });
  };
  window.webContents.on('did-navigate', (_event, address) => {
    const { origin: at, pathname } = new URL(address);
    if (at !== origin || pathname.startsWith('/portal/auth/')) return;
    void giveCookies().catch(() => undefined);
  });
  await window.loadURL(`${origin}/portal/auth/login?return_to=%2Fportal%2F`).catch(() => undefined);
});
