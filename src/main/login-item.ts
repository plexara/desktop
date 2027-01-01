import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  const program = findProgram();
  if (isWanted && /[\n\r]/.test(program)) return; // the rest would be a line of its own
  const file = autostartFile();
  try {
    if (!isWanted) rmSync(file, { force: true });
    else {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, describeAutostart(program));
    }
  } catch {
    // as above
  }
}

/**
 * An AppImage can have another place since, because the person or an update moved it. What else a
 * desktop wrote in the file stays, such as that it is switched off.
 */
export function refreshLoginItem(program = findProgram()): void {
  if (process.platform !== 'linux' || !app.isPackaged || /[\n\r]/.test(program)) return;
  const file = autostartFile();
  try {
    const text = readFileSync(file, 'utf8');
    const [exec, tryExec] = describeProgram(program);
    const lines = text.split('\n').map((line) => {
      if (line.startsWith('Exec=')) return exec;
      return line.startsWith('TryExec=') ? tryExec : line;
    });
    if (lines.join('\n') !== text) writeFileSync(file, lines.join('\n'));
  } catch {
    // It does not start at login, or the disk cannot be written.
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

function describeAutostart(program: string): string {
  const lines = ['[Desktop Entry]', 'Type=Application', `Name=${app.name}`];
  return [...lines, ...describeProgram(program), ''].join('\n');
}

/** `TryExec` has a desktop pass over the entry when the app was removed. */
function describeProgram(program: string): [exec: string, tryExec: string] {
  // What the quotes do not hold gets a backslash, and every backslash here is written twice.
  const quoted = program.replace(/["`$\\%]/g, (mark) => {
    if (mark === '%') return '%%';
    return mark === '\\' ? String.raw`\\\\` : String.raw`\\` + mark;
  });
  return [`Exec="${quoted}"`, `TryExec=${program.replaceAll('\\', '\\\\')}`];
}
