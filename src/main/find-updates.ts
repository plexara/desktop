import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { autoUpdater } from 'electron';
import electronUpdater from 'electron-updater';

import { nameReleaseFile } from '../shared/release.ts';
import { findProgram, refreshLoginItem } from './login-item.ts';
import { releaseKeys } from './release-key.ts';
import { Updates } from './updates.ts';
import type { UpdatesOptions } from './updates.ts';

/**
 * Only a release has the file that says where its updates are. A build that somebody made does not
 * replace itself with a release.
 */
export function findUpdates(
  does: Pick<UpdatesOptions, 'relaunch' | 'onChange'>,
): Updates | undefined {
  if (!existsSync(join(process.resourcesPath, 'app-update.yml'))) return undefined;
  const isLinux = process.platform === 'linux';
  return new Updates({
    ...does,
    onMove: refreshLoginItem,
    updater: electronUpdater.autoUpdater,
    native: process.platform === 'darwin' ? autoUpdater : undefined,
    releaseKeys,
    releaseFile: nameReleaseFile(process.platform, process.arch),
    // Other packages of Linux belong to the administrator, whose password the system asks for.
    installsAtEnd: !isLinux || findProgram() !== process.execPath,
    startsAgain: !isLinux, // there it would start the app with the link it was started with
  });
}
