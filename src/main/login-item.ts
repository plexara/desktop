import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { app } from 'electron';

/** Whether the app starts when the person signs in to the computer. It does not until they ask. */
export function startsAtLogin(): boolean {
  if (process.platform === 'linux') return existsSync(autostartFile());
  return app.getLoginItemSettings().openAtLogin;
}

/** On a disk that cannot be written it stays as it is, and the menu shows that. */
export function setStartsAtLogin(isWanted: boolean): void {
  if (process.platform !== 'linux') {
    app.setLoginItemSettings({ openAtLogin: isWanted });
    return;
  }
  const file = autostartFile();
  try {
    if (!isWanted) rmSync(file, { force: true });
    else {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, describeAutostart(findProgram()));
    }
  } catch {
    // as above
  }
}

/** Electron has nothing for this on Linux. A desktop starts what it finds in this folder. */
function autostartFile(): string {
  return join(app.getPath('appData'), 'autostart', 'plexara-desktop.desktop');
}

/** An AppImage runs from a place that is gone afterwards, and says where it is itself. */
export function findProgram(): string {
  const { APPIMAGE: image, APPDIR: mounted } = process.env;
  const isImage = image !== undefined && mounted !== undefined;
  return isImage && process.execPath.startsWith(`${mounted}/`) ? image : process.execPath;
}

/** `TryExec` has a desktop pass over the entry when the app was removed. */
function describeAutostart(program: string): string {
  // What the quotes do not hold gets a backslash, and every backslash here is written twice.
  const quoted = program.replace(/["`$\\%]/g, (mark) => {
    if (mark === '%') return '%%';
    return mark === '\\' ? String.raw`\\\\` : String.raw`\\` + mark;
  });
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${app.name}`,
    `Exec="${quoted}"`,
    `TryExec=${program.replaceAll('\\', '\\\\')}`,
    '',
  ].join('\n');
}
