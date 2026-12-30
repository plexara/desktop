import { readFile, writeFile } from 'node:fs/promises';

import { describe, expect, it, vi } from 'vitest';

import { Vault } from '../../src/main/vault.ts';
import type { Cipher } from '../../src/main/vault.ts';
import { temporaryPath } from './temporary.ts';

const reverse = (text: string) => Array.from(text).reverse().join('');

/** Not a cipher, but what it writes is not what it was given. The first call is the slowest. */
function createCipher(): Cipher {
  let calls = 0;
  return {
    encrypt: async (text) => {
      await new Promise((resolve) => setTimeout(resolve, 10 - Math.min(9, 5 * calls++)));
      return Buffer.from(`locked:${reverse(text)}`);
    },
    decrypt: (data) => {
      const text = data.toString();
      if (!text.startsWith('locked:')) return Promise.reject(new Error('not mine'));
      return Promise.resolve(reverse(text.slice(7)));
    },
  };
}

describe('Vault', () => {
  it('keeps credentials for the next start, encrypted', async () => {
    const path = await temporaryPath('sign-ins.json');
    const vault = await Vault.load(path, createCipher());
    await vault.set('a', 'credential-a');
    await vault.set('b', 'credential-b');
    expect(vault.get('a')).toBe('credential-a');
    expect(await readFile(path, 'utf8')).not.toContain('credential');

    const next = await Vault.load(path, createCipher());
    expect([next.get('a'), next.get('b'), next.get('c')]).toEqual([
      'credential-a',
      'credential-b',
      undefined,
    ]);
    await next.delete('a');
    const last = await Vault.load(path, createCipher());
    expect([last.get('a'), last.get('b')]).toEqual([undefined, 'credential-b']);
  });

  it('keeps the last of two changes at once', async () => {
    const path = await temporaryPath('sign-ins.json');
    const vault = await Vault.load(path, createCipher());
    await Promise.all([vault.set('a', 'old'), vault.set('a', 'new')]);
    expect((await Vault.load(path, createCipher())).get('a')).toBe('new');
  });

  it('waits for what is being written', async () => {
    const path = await temporaryPath('sign-ins.json');
    const vault = await Vault.load(path, createCipher());
    void vault.set('a', '1');
    void vault.set('a', '2');
    await vault.settle();
    expect((await Vault.load(path, createCipher())).get('a')).toBe('2');
  });

  it('writes and reads nothing without a cipher', async () => {
    const path = await temporaryPath('sign-ins.json');
    await writeFile(path, '{"b":"b2xk"}');
    const vault = await Vault.load(path, undefined);
    expect(vault.get('b')).toBeUndefined();
    await vault.set('a', 'credential-a');
    expect(vault.get('a')).toBe('credential-a');
    expect(await readFile(path, 'utf8')).toBe('{"b":"b2xk"}');
  });

  it('forgets what it cannot read, and keeps the rest', async () => {
    const path = await temporaryPath('sign-ins.json');
    const good = Buffer.from('locked:doog').toString('base64');
    await writeFile(path, JSON.stringify({ a: 'c3RyYW5nZQ==', b: 7, c: null, d: good }));
    const vault = await Vault.load(path, createCipher());
    expect(['a', 'b', 'c', 'd'].map((id) => vault.get(id))).toEqual([
      undefined,
      undefined,
      undefined,
      'good',
    ]);
    await writeFile(path, 'not JSON');
    expect((await Vault.load(path, createCipher())).get('d')).toBeUndefined();
  });

  it('writes nothing when there was nothing to delete', async () => {
    const path = await temporaryPath('sign-ins.json');
    await (await Vault.load(path, createCipher())).delete('a');
    await expect(readFile(path)).rejects.toThrow('ENOENT');
  });

  it('says when it could not write, and writes the next time', async () => {
    const cipher = createCipher();
    const locked = vi.spyOn(cipher, 'encrypt').mockRejectedValue(new Error('locked'));
    const path = await temporaryPath('sign-ins.json');
    const vault = await Vault.load(path, cipher);
    await expect(vault.set('a', '1')).rejects.toThrow('locked');
    locked.mockRestore();
    await vault.set('b', '2');
    expect((await Vault.load(path, createCipher())).get('a')).toBe('1');
  });
});
