import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { app, powerMonitor, protocol, safeStorage } from 'electron';

import { answerAppPage, appScheme } from './app-page.ts';
import { confineEverything } from './confine.ts';
import { drawLogo } from './draw-logo.ts';
import { WholeFile } from './file.ts';
import { setAppMenu } from './menus.ts';
import { Shell } from './shell.ts';
import { Systems } from './systems.ts';
import { Vault } from './vault.ts';
import type { Cipher } from './vault.ts';

const pageDirectory = join(import.meta.dirname, 'page');

/** Links that came before the window, as when a link starts the app. */
const waiting: string[] = [];
let shell: Shell | undefined;
let isEnding = false;

function receiveLink(link: string): void {
  if (isEnding) startAgain(link);
  else if (shell === undefined) waiting.push(link);
  else void shell.openLink(link);
}

/** For a person who starts the app while it still waits for a slow system before it ends. */
function startAgain(...links: string[]): void {
  const own = process.argv.slice(1).filter((it) => !it.startsWith('plexara:'));
  app.relaunch({ args: [...own, ...links] });
}

/** Windows and Linux pass a link as an argument of the program. */
function findLink(commandLine: readonly string[]): string | undefined {
  return commandLine.find((argument) => argument.startsWith('plexara:'));
}

/** Linux without a key store falls back to a fixed key, which protects nothing. */
async function findCipher(): Promise<Cipher | undefined> {
  const isPlain =
    process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text';
  if (isPlain || !(await safeStorage.isAsyncEncryptionAvailable())) return undefined;
  return {
    encrypt: (text) => safeStorage.encryptStringAsync(text),
    decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
  };
}

async function start(): Promise<void> {
  const inData = (name: string) => join(app.getPath('userData'), name);
  const started = new Shell({
    systems: await Systems.load(inData('systems.json'), !app.isPackaged),
    vault: await Vault.load(inData('sign-ins.json'), await findCipher()),
    placeFile: new WholeFile(inData('window.json')),
    drawLogo,
  });
  endInOrder(started);
  protocol.handle(
    appScheme.scheme,
    (request) =>
      started.answer(request.url) ??
      answerAppPage(request, (name) => readFile(join(pageDirectory, name), 'utf8')),
  );
  // An installed app has its icon from the package.
  if (!app.isPackaged) app.dock?.setIcon(join(import.meta.dirname, '../assets/icon-mac.png'));
  setAppMenu(started);
  await started.show();
  shell = started;
  for (const link of waiting.splice(0)) await started.openLink(link);

  app.on('activate', () => {
    if (isEnding) startAgain();
    else void started.show();
  });
  powerMonitor.on('resume', () => {
    started.wake();
  });
}

/** Lets the pages ask about unsaved work, and then waits for what must not be cut off. */
function endInOrder(started: Shell): void {
  let state: 'open' | 'asking' | 'ending' = 'open';
  app.on('before-quit', (event) => {
    if (state === 'ending') return;
    event.preventDefault();
    if (state === 'asking') return;
    state = 'asking';
    void started
      .leave()
      .catch(() => true) // a fault must not keep the app from ending
      .then((hasLeft) => {
        state = hasLeft ? 'ending' : 'open';
        // Not while Electron still handles this event: it would forget that the app is ending.
        setImmediate(() => {
          if (hasLeft) app.quit();
        });
      });
  });
  app.on('will-quit', (event) => {
    event.preventDefault();
    isEnding = true;
    // Longer than a renewal may take.
    const patience = new Promise((resolve) => setTimeout(resolve, 20_000));
    void Promise.race([started.settle(), patience]).finally(() => {
      app.exit();
    });
  });
}

if (app.requestSingleInstanceLock()) {
  app.enableSandbox();
  protocol.registerSchemesAsPrivileged([appScheme]);
  confineEverything(app);
  // A build that is not installed leaves the links of the computer alone.
  if (app.isPackaged && process.platform === 'win32') app.setAsDefaultProtocolClient('plexara');

  app.on('open-url', (event, link) => {
    event.preventDefault();
    receiveLink(link);
  });
  app.on('second-instance', (_event, commandLine) => {
    const link = findLink(commandLine);
    if (link !== undefined) receiveLink(link);
    else if (isEnding) startAgain();
    else void shell?.show();
  });
  const link = findLink(process.argv);
  if (link !== undefined) receiveLink(link);

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  void app.whenReady().then(start);
} else {
  app.quit();
}
