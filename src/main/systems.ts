import { randomUUID } from 'node:crypto';

import { WholeFile } from './file.ts';
import { isObject, readObject } from './json.ts';
import { readName, readOrigin } from './links.ts';

/** A Plexara that the person added. The id names its storage and is never shown to a page. */
export interface System {
  readonly id: string;
  readonly origin: string;
  readonly name: string;
}

const uuid = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/;

/** The systems in the order of their tabs, kept in a file. */
export class Systems {
  readonly #file: WholeFile;
  #list: readonly System[];

  private constructor(file: WholeFile, list: readonly System[]) {
    this.#file = file;
    this.#list = list;
  }

  static async load(path: string, allowLoopback: boolean): Promise<Systems> {
    const file = new WholeFile(path);
    const text = await file.read();
    if (text === undefined) return new Systems(file, []);
    const list = readSystems(text, allowLoopback);
    if (list === undefined) await file.setAside();
    return new Systems(file, list ?? []);
  }

  get all(): readonly System[] {
    return this.#list;
  }

  find(origin: string): System | undefined {
    return this.#list.find((system) => system.origin === origin);
  }

  /** Adds a system at the end. One with this origin stays as it is. */
  async add(origin: string, name: string): Promise<System> {
    const existing = this.find(origin);
    if (existing !== undefined) return existing;
    const system = { id: randomUUID(), origin, name: readName(name, origin) };
    await this.#save([...this.#list, system]);
    return system;
  }

  async rename(id: string, name: string): Promise<void> {
    await this.#save(
      this.#list.map((system) =>
        system.id === id ? { ...system, name: readName(name, system.origin) } : system,
      ),
    );
  }

  /** Moves a system to a place in the order. A place outside of it is the nearest end. */
  async move(id: string, place: number): Promise<void> {
    const system = this.#list.find((candidate) => candidate.id === id);
    if (system === undefined) return;
    const others = this.#list.filter((candidate) => candidate !== system);
    await this.#save(others.toSpliced(Math.max(0, place), 0, system));
  }

  async remove(id: string): Promise<void> {
    await this.#save(this.#list.filter((system) => system.id !== id));
  }

  /** Waits for the writes that were asked for. */
  settle(): Promise<void> {
    return this.#file.settle();
  }

  async #save(list: readonly System[]): Promise<void> {
    this.#list = list;
    await this.#file.write(`${JSON.stringify({ version: 1, systems: list }, null, 2)}\n`);
  }
}

function readSystems(text: string, allowLoopback: boolean): System[] | undefined {
  const content = readObject(text);
  if (content?.['version'] !== 1 || !Array.isArray(content['systems'])) return undefined;
  const systems = content['systems'].map((entry) => readSystem(entry, allowLoopback));
  return systems.every((system) => system !== undefined) ? systems : undefined;
}

function readSystem(entry: unknown, allowLoopback: boolean): System | undefined {
  if (!isObject(entry)) return undefined;
  const { id, origin, name } = entry;
  if (typeof id !== 'string' || !uuid.test(id)) return undefined;
  if (typeof origin !== 'string' || readOrigin(origin, allowLoopback) !== origin) return undefined;
  return typeof name === 'string' ? { id, origin, name: readName(name, origin) } : undefined;
}
