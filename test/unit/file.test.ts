import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

import { describe, expect, it } from 'vitest';

import { WholeFile } from '../../src/main/file.ts';
import { temporaryPath } from './temporary.ts';

describe('WholeFile', () => {
  it('reads what was written, and nothing when there is no file', async () => {
    const file = new WholeFile(await temporaryPath('a.json'));
    expect(await file.read()).toBeUndefined();
    await file.write('déjà');
    expect(await file.read()).toBe('déjà');
  });

  it('does not take another fault for a missing file', async () => {
    const path = await temporaryPath('a.json');
    await mkdir(path);
    await expect(new WholeFile(path).read()).rejects.toThrow('EISDIR');
  });

  it('keeps the last of many writes, and leaves nothing beside it', async () => {
    const path = await temporaryPath('a.json');
    const file = new WholeFile(path);
    await Promise.all(Array.from({ length: 20 }, (_, i) => file.write(String(i).repeat(1000 - i))));
    expect(await readFile(path, 'utf8')).toBe('19'.repeat(981));
    expect(await readdir(dirname(path))).toEqual(['a.json']);
  });

  it.skipIf(process.platform === 'win32')('is for its owner only', async () => {
    const path = await temporaryPath('a.json');
    await new WholeFile(path).write('');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it('says when a write failed, and writes again after it', async () => {
    const path = await temporaryPath('later/a.json');
    const file = new WholeFile(path);
    await expect(file.write('1')).rejects.toThrow('ENOENT');
    await mkdir(dirname(path));
    await file.write('2');
    expect(await file.read()).toBe('2');
  });

  it('waits for what is being written', async () => {
    const path = await temporaryPath('a.json');
    const file = new WholeFile(path);
    void file.write('1');
    void file.write('2');
    await file.settle();
    expect(await readdir(dirname(path))).toEqual(['a.json']);
    expect(await readFile(path, 'utf8')).toBe('2');
  });

  it('sets a file aside', async () => {
    const path = await temporaryPath('a.json');
    const file = new WholeFile(path);
    await file.write('?');
    await file.setAside();
    expect(await readdir(dirname(path))).toEqual(['a.json.unreadable']);
  });
});
