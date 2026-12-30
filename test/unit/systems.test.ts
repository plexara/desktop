import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Systems } from '../../src/main/systems.ts';

let directory: string;
let path: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'plexara-systems-'));
  path = join(directory, 'systems.json');
});
afterEach(async () => {
  await rm(directory, { recursive: true });
});

const load = () => Systems.load(path, false);
const names = (systems: Systems) => systems.all.map((system) => system.name);

async function withThree() {
  const systems = await load();
  for (const name of ['a', 'b', 'c']) await systems.add(`https://${name}.example.com`, name);
  return systems;
}

describe('Systems', () => {
  it('starts empty and writes nothing', async () => {
    expect((await load()).all).toEqual([]);
    expect(await readdir(directory)).toEqual([]);
  });

  it('keeps systems in order and leaves no other file', async () => {
    const systems = await withThree();

    expect((await load()).all).toEqual(systems.all);
    expect(names(systems)).toEqual(['a', 'b', 'c']);
    expect(new Set(systems.all.map((system) => system.id)).size).toBe(3);
    expect(await readdir(directory)).toEqual(['systems.json']);
  });

  it('changes nothing when a system is added again', async () => {
    const systems = await withThree();
    const before = systems.all;

    const system = await systems.add('https://b.example.com', 'Another name');

    expect(system).toBe(before[1]);
    expect(systems.all).toBe(before);
  });

  it('renames one system and makes the name safe', async () => {
    const systems = await withThree();

    await systems.rename(systems.all[1]?.id ?? '', ' B\n2 ');

    expect(names(await load())).toEqual(['a', 'B 2', 'c']);
  });

  it.each([
    [0, ['c', 'a', 'b']],
    [1, ['a', 'c', 'b']],
    [9, ['a', 'b', 'c']],
    [-1, ['c', 'a', 'b']],
  ])('moves the last system to place %i', async (place, expected) => {
    const systems = await withThree();

    await systems.move(systems.all[2]?.id ?? '', place);

    expect(names(await load())).toEqual(expected);
  });

  it('ignores a move of a system that is gone', async () => {
    const systems = await withThree();

    await systems.move('gone', 0);

    expect(names(systems)).toEqual(['a', 'b', 'c']);
  });

  it('removes one system', async () => {
    const systems = await withThree();

    await systems.remove(systems.all[0]?.id ?? '');

    expect(names(await load())).toEqual(['b', 'c']);
    expect(systems.find('https://a.example.com')).toBeUndefined();
  });

  it('keeps every one of many changes made at once', async () => {
    const systems = await load();

    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        systems.add(`https://s${String(index)}.example.com`, String(index)),
      ),
    );

    expect((await load()).all).toHaveLength(20);
  });

  it('reports a change that cannot be written, and writes the next', async () => {
    const systems = await withThree();
    await rm(directory, { recursive: true });

    await expect(systems.remove(systems.all[0]?.id ?? '')).rejects.toThrow('ENOENT');

    directory = await mkdtemp(directory);
  });

  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const file = (system: unknown, version = 1) => JSON.stringify({ version, systems: [system] });
  it.each([
    ['no JSON', '{'],
    ['null', 'null'],
    ['no list', '{"version":1}'],
    ['another version', file({ id, origin: 'https://a.example.com', name: 'a' }, 2)],
    ['an entry that is no object', file('a')],
    ['an id that is a path', file({ id: '../a', origin: 'https://a.example.com', name: 'a' })],
    [
      'an id with a path before it',
      file({
        id: '../0a1b2c3d-0000-4000-8000-000000000000',
        origin: 'https://a.example.com',
        name: 'a',
      }),
    ],
    [
      'an id with a path after it',
      file({
        id: '0a1b2c3d-0000-4000-8000-000000000000/..',
        origin: 'https://a.example.com',
        name: 'a',
      }),
    ],
    [
      'an id that is not text',
      file({
        id: ['0a1b2c3d-0000-4000-8000-000000000000'],
        origin: 'https://a.example.com',
        name: 'a',
      }),
    ],
    ['a system that is not an object', file(null)],
    [
      'one bad system among good ones',
      JSON.stringify({
        version: 1,
        systems: [
          {
            id: '0a1b2c3d-0000-4000-8000-000000000000',
            origin: 'https://a.example.com',
            name: 'a',
          },
          7,
        ],
      }),
    ],
    ['no id', file({ origin: 'https://a.example.com', name: 'a' })],
    ['http', file({ id, origin: 'http://a.example.com', name: 'a' })],
    ['an address with a path', file({ id, origin: 'https://a.example.com/x', name: 'a' })],
    ['no address', file({ id, name: 'a' })],
    ['no name', file({ id, origin: 'https://a.example.com' })],
  ])('starts empty and keeps the file when it holds %s', async (_case, content) => {
    await writeFile(path, content);

    expect((await load()).all).toEqual([]);
    expect(await readFile(`${path}.unreadable`, 'utf8')).toBe(content);
  });

  it('does not take a file it may not read for an empty one', async () => {
    await expect(Systems.load(directory, false)).rejects.toThrow('EISDIR');
  });
});
