import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { app, dialog, powerMonitor, protocol, safeStorage } from 'electron';

import { answerAppPage, appScheme } from './app-page.ts';
import { showBadge } from './badge.ts';
import { confineEverything } from './confine.ts';
import { drawLogo } from './draw-logo.ts';
import { WholeFile } from './file.ts';
import { findUpdates } from './find-updates.ts';
import { findProgram, refreshLoginItem } from './login-item.ts';
import { describeLoginItem, setAppMenu } from './menus.ts';
import { Shell } from './shell.ts';
import { checkOnlyEnglish } from './spelling.ts';
import { Systems } from './systems.ts';
import { TrayIcon } from './tray.ts';
import type { Updates } from './updates.ts';
import { Vault } from './vault.ts';
import type { Cipher } from './vault.ts';

const pageDirectory = join(import.meta.dirname, 'page');

/** Links that came before the window, as when a link starts the app. */
const waiting: string[] = [];
let shell: Shell | undefined;
let tray: TrayIcon | undefined;
let updates: Updates | undefined;
let isEnding = false;

function receiveLink(link: string): void {
  if (isEnding) startAgain(link);
  else if (shell === undefined) waiting.push(link);
  else void shell.openLink(link);
}

/** For a person who starts the app while it still waits for a slow system before it ends. */
function startAgain(...links: string[]): void {
  if (updates?.startAgain() !== true) relaunch(links); // the new version comes without the link
}

/** With what the app was started with, but without the link of that time. */
function relaunch(links: string[] = [], program = findProgram()): void {
  const own = process.argv.slice(1).filter((it) => !it.startsWith('plexara:'));
  app.relaunch({ execPath: program, args: [...own, ...links] });
}

/** For a person who starts the app again, or clicks its icon. */
function comeToFront(): void {
  if (isEnding) startAgain();
  else void shell?.show();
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
  const ownItems = () => [
    describeLoginItem(refreshMenus),
    ...(updates === undefined ? [] : [updates.describeItem()]),
  ];
  const refreshMenus = () => {
    setAppMenu(started, ownItems);
    tray?.refresh();
  };
  const started = new Shell({
    systems: await Systems.load(inData('systems.json'), !app.isPackaged),
    vault: await Vault.load(inData('sign-ins.json'), await findCipher()),
    placeFile: new WholeFile(inData('window.json')),
    drawLogo,
    showCount: (count, window) => {
      showBadge(count, window);
      tray?.showCount(count);
    },
    ownItems,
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
  // On macOS an app without a window is in the Dock.
  if (process.platform !== 'darwin') {
    tray = new TrayIcon(join(import.meta.dirname, 'icon.png'), comeToFront, ownItems);
  }
  updates = findUpdates({
    relaunch: (program) => {
      relaunch([], program);
    },
    onChange: refreshMenus,
  });
  refreshLoginItem();
  refreshMenus();
  await started.show();
  shell = started;
  for (const link of waiting.splice(0)) await started.openLink(link);
  updates?.start();

  app.on('activate', comeToFront);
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
          else updates?.stay();
        });
      });
  });
  let isFinished = false;
  app.on('will-quit', (event) => {
    if (isFinished) return; // it is the updater that ends the app
    event.preventDefault();
    isEnding = true;
    // Longer than a renewal and a sign-out after it may take.
    const patience = new Promise((resolve) => setTimeout(resolve, 30_000));
    void Promise.race([started.settle(), patience]).finally(() => {
      isFinished = true;
      if (updates?.finish() !== true) app.exit();
    });
  });
}

/** Where Linux does not let an AppImage have a sandbox, its own start script turns it off. */
async function refuseWithoutSandbox(): Promise<void> {
  await app.whenReady();
  await dialog.showMessageBox({
    type: 'error',
    message: 'Plexara Desktop cannot protect you on this system in this way.',
    detail:
      'This Linux does not let an AppImage use the sandbox that keeps web pages away from your computer. Install the .deb or .rpm package in its place.',
  });
  app.exit(1);
}

/** Chromium takes the switch with one dash or two, and with any value. Electron has the other way. */
const isWithoutSandbox =
  process.argv.some((argument) => /^--?no-sandbox(=|$)/.test(argument)) ||
  process.env['ELECTRON_DISABLE_SANDBOX'] !== undefined;

if (process.platform === 'linux' && isWithoutSandbox) {
  void refuseWithoutSandbox();
} else if (app.requestSingleInstanceLock()) {
  app.enableSandbox();
  protocol.registerSchemesAsPrivileged([appScheme]);
  confineEverything(app);
  checkOnlyEnglish();
  // A build that is not installed leaves the links of the computer alone.
  if (app.isPackaged && process.platform === 'win32') {
    app.setAsDefaultProtocolClient('plexara');
    // As in electron-builder.yml. Windows shows notifications of what it knows by this name.
    app.setAppUserModelId('io.plexara.desktop');
  }

  app.on('open-url', (event, link) => {
    event.preventDefault();
    receiveLink(link);
  });
  app.on('second-instance', (_event, commandLine) => {
    const link = findLink(commandLine);
    if (link !== undefined) receiveLink(link);
    else comeToFront();
  });
  const link = findLink(process.argv);
  if (link !== undefined) receiveLink(link);

  void app.whenReady().then(start);
} else {
  app.quit();
}
