import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { parseUpdateInfo } from 'electron-updater/out/providers/Provider.js';
import { expect, it } from 'vitest';

import { signRelease } from '../../scripts/release-signature.ts';
import { describeRelease } from '../../src/shared/release.ts';
import { temporaryPath } from './temporary.ts';

const keys = generateKeyPairSync('ed25519');
const inPem = (pair: typeof keys) =>
  pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const key = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const names = ['latest-linux-arm64.yml', 'latest-linux.yml', 'latest-mac.yml', 'latest.yml'];
const version = '1.1.0';
const file = 'plexara-desktop-mac-arm64.zip';

async function build(url = file) {
  const folder = await temporaryPath('release');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, file), 'a package');
  const sha512 = createHash('sha512').update('a package').digest('base64');
  const text = `version: ${version}\nfiles:\n  - url: ${url}\n    sha512: ${sha512}\n`;
  // The updater reads none of the last two.
  for (const name of [...names, 'not-latest.yml', 'latest.yml.old']) {
    await writeFile(join(folder, name), text);
  }
  return folder;
}

const run = (folder: string, changes = {}) =>
  signRelease({ folder, version, key, releaseKeys: [inPem(keys)], hasMac: true, ...changes });

it('signs each file so that the app takes it, and under its own name', async () => {
  const folder = await build();
  const other = inPem(generateKeyPairSync('ed25519'));
  expect(await run(folder, { releaseKeys: [other, inPem(keys)] })).toEqual(names);
  for (const name of names) {
    const text = await readFile(join(folder, name), 'utf8');
    const release = parseUpdateInfo(text, name, new URL('file:///')) as ReturnType<
      typeof parseUpdateInfo
    > & { signature: string };
    const signature = Buffer.from(release.signature, 'base64');
    for (const it of names) {
      const isOwn = verify(null, Buffer.from(describeRelease(it, release)), inPem(keys), signature);
      expect(isOwn).toBe(it === name);
    }
  }
});

it('signs a release that has no update for macOS', async () => {
  const folder = await build();
  await rm(join(folder, 'latest-mac.yml'));
  const others = names.filter((name) => name !== 'latest-mac.yml');
  expect(await run(folder, { hasMac: false })).toEqual(others);
  await expect(run(folder)).rejects.toThrow('latest-mac.yml, latest.yml, found');
});

it('signs nothing that is not as expected', async () => {
  const missing = await build();
  await rm(join(missing, 'latest.yml'));
  await expect(run(missing)).rejects.toThrow('expected latest-linux-arm64.yml');
  // A package for macOS without a signature must not be offered as an update.
  await expect(run(await build(), { hasMac: false })).rejects.toThrow('found latest-linux-arm64');
  const folder = await build();
  await expect(run(folder, { version: '1.1.1' })).rejects.toThrow('is for 1.1.0');
  const other = inPem(generateKeyPairSync('ed25519'));
  await expect(run(folder, { releaseKeys: [other] })).rejects.toThrow('the key does not belong');
  expect(await readFile(join(folder, 'latest.yml'), 'utf8')).not.toContain('signature');
  const text = await readFile(join(folder, names[0] ?? ''), 'utf8');
  await writeFile(join(folder, names[0] ?? ''), `${text}    isAdminRightsRequired: true\n`);
  await expect(run(folder)).rejects.toThrow('asks for an administrator');
  await writeFile(join(folder, names[0] ?? ''), text);
  await writeFile(join(folder, file), 'another package');
  await expect(run(folder)).rejects.toThrow('was changed');
  for (const url of [`https://example.com/${file}`, `../${file}`, `a${file}`, `${file}?a`]) {
    await expect(run(await build(url))).rejects.toThrow('names');
  }
});
