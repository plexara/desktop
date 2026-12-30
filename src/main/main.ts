import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { app, powerMonitor, protocol, safeStorage } from 'electron';

import { answerAppPage, appScheme } from './app-page.ts';
import { confineEverything } from './confine.ts';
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

function receiveLink(link: string): void {
  if (shell === undefined) waiting.push(link);
  else void shell.openLink(link);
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
  protocol.handle(appScheme.scheme, (request) =>
    answerAppPage(request, (name) => readFile(join(pageDirectory, name), 'utf8')),
  );
  const inData = (name: string) => join(app.getPath('userData'), name);
  const started = new Shell({
    systems: await Systems.load(inData('systems.json'), !app.isPackaged),
    vault: await Vault.load(inData('sign-ins.json'), await findCipher()),
    placeFile: new WholeFile(inData('window.json')),
  });
  setAppMenu(started);
  await started.show();
  shell = started;
  for (const link of waiting.splice(0)) await started.openLink(link);

  app.on('activate', () => void started.show());
  powerMonitor.on('resume', () => {
    started.wake();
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
    if (link === undefined) void shell?.show();
    else receiveLink(link);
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
