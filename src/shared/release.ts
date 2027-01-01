/** What a release says about itself, as far as its signature covers it. */
export interface Release {
  readonly version: string;
  readonly files: readonly { readonly url: string; readonly sha512: string }[];
}

/**
 * The text that is signed. A change here makes every app that is installed refuse what comes next.
 * It has the name of the file, because each kind of computer has its own, and the package of another
 * one would take the place of the app and not run.
 */
export function describeRelease(fileName: string, { version, files }: Release): string {
  const list = files.map(({ url, sha512 }) => [url, sha512]);
  return JSON.stringify(['plexara-desktop release', fileName, version, list]);
}

/** The file that `electron-updater` reads on this kind of computer. */
export function nameReleaseFile(platform: string, architecture: string): string {
  if (platform === 'darwin') return 'latest-mac.yml';
  if (platform === 'win32') return 'latest.yml';
  return architecture === 'x64' ? 'latest-linux.yml' : `latest-linux-${architecture}.yml`;
}
