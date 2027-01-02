/**
 * Signs what the updater reads about a release, in each `latest*.yml`. The app takes no update
 * without this signature: see src/main/updates.ts.
 */
import { createHash, sign, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { parseUpdateInfo } from 'electron-updater/out/providers/Provider.js';

import { describeRelease, nameReleaseFile } from '../src/shared/release.ts';

interface Signing {
  folder: string;
  version: string;
  /** The private key, in PEM. */
  key: string;
  /** What the app takes. */
  releaseKeys: readonly string[];
  /** Without a signature of Apple, the app on macOS takes no update, and there is nothing to read. */
  hasMac: boolean;
}

const all = [
  nameReleaseFile('linux', 'arm64'),
  nameReleaseFile('linux', 'x64'),
  nameReleaseFile('darwin', 'arm64'),
  nameReleaseFile('win32', 'x64'),
];

export async function signRelease({ folder, version, key, releaseKeys, hasMac }: Signing) {
  const wanted = all.filter((name) => hasMac || name !== nameReleaseFile('darwin', 'arm64'));
  const found = (await readdir(folder)).filter((name) => /^latest.*\.yml$/.test(name)).toSorted();
  if (found.join() !== wanted.join()) {
    throw new Error(`expected ${wanted.join(', ')}, found ${found.join(', ')}`);
  }
  for (const name of found) {
    const path = join(folder, name);
    // With the parser of the app.
    const release = parseUpdateInfo(await readFile(path, 'utf8'), name, new URL('file:///'));
    if (release.version !== version) throw new Error(`${name} is for ${release.version}`);
    for (const { url, sha512, ...others } of release.files) {
      if ('isAdminRightsRequired' in others) throw new Error(`${name} asks for an administrator`);
      // Only a file of this release, by its name. What is signed is what is published.
      if (!/^plexara-desktop-[\w-]+\.\w+$/.test(url)) throw new Error(`${name} names ${url}`);
      if ((await checksum(join(folder, url))) !== sha512) throw new Error(`${url} was changed`);
    }
    const text = Buffer.from(describeRelease(name, release));
    const signature = sign(null, text, key);
    if (!releaseKeys.some((it) => verify(null, text, it, signature))) {
      throw new Error('the key does not belong to src/main/release-key.ts');
    }
    await appendFile(path, `signature: ${signature.toString('base64')}\n`);
  }
  return found;
}

async function checksum(path: string): Promise<string> {
  const hash = createHash('sha512');
  await pipeline(createReadStream(path), hash);
  return hash.digest('base64');
}
