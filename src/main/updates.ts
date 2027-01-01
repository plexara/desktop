import { verify } from 'node:crypto';

import { app, dialog, Notification } from 'electron';
import type { AutoUpdater, MenuItemConstructorOptions } from 'electron';
import type { AppUpdater } from 'electron-updater';

import { describeRelease } from '../shared/release.ts';
import type { Release } from '../shared/release.ts';

const checkEvery = 4 * 60 * 60_000;
/** An installer that says nothing must not keep the app from ending. */
const patience = 60_000;

type State = 'idle' | 'checking' | 'loading' | 'ready';

/** What is used of `electron-updater`. */
type Updater = Pick<
  AppUpdater,
  | 'allowDowngrade'
  | 'autoInstallOnAppQuit'
  | 'checkForUpdates'
  | 'disableWebInstaller'
  | 'isUpdateSupported'
  | 'logger'
  | 'on'
  | 'quitAndInstall'
  | 'requestHeaders'
>;

export interface UpdatesOptions {
  updater: Updater;
  /** On macOS, Electron's own updater. It has the last word on a package, after the other one. */
  native?: Pick<AutoUpdater, 'on'> | undefined;
  /** The public halves of the keys that sign releases, in PEM. */
  releaseKeys: readonly string[];
  /** The file that says what the newest release is, for this kind of computer. */
  releaseFile: string;
  /** Whether it can be installed when the app ends, without asking for a password. */
  installsAtEnd: boolean;
  /** Whether what installs it starts the app again. */
  startsAgain: boolean;
  /** Has the app start again when it has ended, from another place when it was moved. */
  relaunch: (program?: string) => void;
  /** An update put an AppImage in another place, because its name has the version. */
  onMove: (program: string) => void;
  onChange: () => void;
}

/** Gets new versions of the app, and installs them when it ends. */
export class Updates {
  readonly #options: UpdatesOptions;
  #state: State = 'idle';
  /** The version that was loaded last. */
  #version: string | undefined;
  /** The version that came last, which macOS may still refuse. */
  #coming: string | undefined;
  #isRestarting = false;
  /** Where an AppImage is after an update, when its name has the version. */
  #program: string | undefined;

  constructor(options: UpdatesOptions) {
    this.#options = options;
    const { updater, native, installsAtEnd } = options;
    updater.logger = null; // it writes addresses and paths
    updater.allowDowngrade = false; // an old release has a good signature too
    updater.disableWebInstaller = true; // it loads a second file, which has no signature
    updater.autoInstallOnAppQuit = installsAtEnd;
    // In place of a number that it makes for each computer and sends each time.
    updater.requestHeaders = { 'x-user-staging-id': 'none' };
    const isSupported = updater.isUpdateSupported;
    updater.isUpdateSupported = async (release) => {
      // An error, and not a no, which would say that there is nothing newer.
      if (!this.#isOurs(release)) throw new Error('the release has no signature of ours');
      return !(this.#is('ready') && release.version === this.#version) && isSupported(release);
    };
    updater.on('update-available', () => {
      if (!this.#is('ready')) this.#change('loading');
    });
    updater.on('update-downloaded', ({ version }) => {
      this.#coming = version;
      if (native === undefined) this.#finishLoading();
    });
    native?.on('update-downloaded', () => {
      this.#finishLoading();
    });
    updater.on('error', () => {
      if (!this.#is('ready')) this.#change('idle');
    });
    updater.on('appimage-filename-updated', (program) => {
      this.#program = program;
      options.onMove(program);
    });
  }

  /** Looks for a new version now and then, also for one that is newer than what is loaded. */
  start(): void {
    void this.#check();
    setInterval(() => void this.#check(), checkEvery);
  }

  describeItem(): MenuItemConstructorOptions {
    if (this.#is('ready')) {
      return {
        label: 'Restart to Update',
        click: () => {
          this.#isRestarting = true;
          app.quit(); // pages with unsaved work may ask, and the person may stay
        },
      };
    }
    return {
      label: this.#is('loading') ? 'Downloading Update…' : 'Check for Updates…',
      enabled: this.#is('idle'),
      click: () => void this.#checkAndTell(),
    };
  }

  /** The person stayed, so the next end is an ordinary one. */
  stay(): void {
    this.#isRestarting = false;
  }

  /**
   * The person starts the app while it ends. The old version must not start while the new one is
   * being installed, so the new one does. Gives whether it will.
   */
  startAgain(): boolean {
    if (this.#isRestarting) return true;
    const { updater } = this.#options;
    this.#isRestarting = updater.autoInstallOnAppQuit && this.#is('ready');
    // The old version starts then, and what comes from now on must not be installed meanwhile.
    if (!this.#isRestarting) updater.autoInstallOnAppQuit = false;
    return this.#isRestarting;
  }

  /** The last thing the app does. Gives whether the updater ends the app. */
  finish(): boolean {
    if (!this.#isRestarting) return false;
    const { updater, startsAgain, relaunch } = this.#options;
    let isComing = false;
    const comeBack = () => {
      if (!isComing) relaunch(this.#program);
      isComing = true;
    };
    const giveUp = () => {
      comeBack();
      app.exit(); // where the updater tries once more, and may report an error again
    };
    updater.on('error', giveUp); // as when the person gave no password
    setTimeout(giveUp, patience);
    updater.quitAndInstall(true, startsAgain);
    if (!startsAgain) comeBack(); // what installs it has ended by now
    return true;
  }

  async #checkAndTell(): Promise<void> {
    const outcome = await this.#check();
    if (outcome === 'found') return; // the menu says it, and a notification when it is there
    const isNewest = outcome === 'newest';
    await dialog.showMessageBox({
      type: 'info',
      message: isNewest
        ? 'You have the newest version.'
        : 'The app could not look for a new version.',
      detail: isNewest ? `${app.name} ${app.getVersion()}` : 'Try again later.',
    });
  }

  async #check(): Promise<'found' | 'newest' | 'failed'> {
    if (this.#is('checking') || this.#is('loading')) return 'found';
    if (this.#is('idle')) this.#change('checking');
    try {
      const result = await this.#options.updater.checkForUpdates();
      if (result === null) return 'failed';
      result.downloadPromise?.catch(() => {
        // It was there, and only what comes after the download failed.
        if (this.#version === result.updateInfo.version) return;
        // With it goes what was loaded before, so that is no longer there to install.
        this.#version = undefined;
        this.#change('idle');
      });
      return result.isUpdateAvailable ? 'found' : 'newest';
    } catch {
      return 'failed';
    } finally {
      if (this.#is('checking')) this.#change('idle');
    }
  }

  /**
   * GitHub holds the files and their checksums. Only the key of the releases says that they are
   * ours. What the signature does not cover and the updater would follow has to be as expected.
   */
  #isOurs(release: Release & { signature?: unknown; packages?: unknown; tag?: unknown }): boolean {
    const { signature, packages, tag, version, files } = release;
    if (typeof signature !== 'string' || packages !== undefined) return false;
    // It would run the installer with the rights of an administrator.
    if (files.some((file) => 'isAdminRightsRequired' in file)) return false;
    if (tag !== undefined && tag !== `v${version}`) return false; // it is a part of each address
    const { releaseFile, releaseKeys } = this.#options;
    const text = Buffer.from(describeRelease(releaseFile, release));
    return releaseKeys.some((key) => verify(null, text, key, Buffer.from(signature, 'base64')));
  }

  #finishLoading(): void {
    this.#version = this.#coming;
    this.#change('ready');
    const { installsAtEnd } = this.#options;
    new Notification({
      title: `${app.name} ${this.#version ?? ''} is ready`,
      body: installsAtEnd
        ? 'It is installed when you quit the app.'
        : 'Choose "Restart to Update" in the menu of the app.',
    }).show();
  }

  /** An event can have changed it, which the compiler does not see. */
  #is(state: State): boolean {
    return this.#state === state;
  }

  #change(state: State): void {
    this.#state = state;
    this.#options.onChange();
  }
}
