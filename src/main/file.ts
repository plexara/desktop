import { readFile, rename, writeFile } from 'node:fs/promises';

/** A small file that is always whole: it is written beside its place and then moved there. */
export class WholeFile {
  readonly #path: string;
  #written: Promise<unknown> = Promise.resolve();

  constructor(path: string) {
    this.#path = path;
  }

  /** The text, or undefined when there is no file. */
  async read(): Promise<string | undefined> {
    try {
      return await readFile(this.#path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  /** Writes after the writes before it, so that the last one asked for is the one that stays. */
  write(text: string): Promise<void> {
    const written = this.#written.then(async () => {
      const next = `${this.#path}.next`;
      await writeFile(next, text, { mode: 0o600 });
      await rename(next, this.#path);
    });
    this.#written = written.catch(() => undefined);
    return written;
  }

  /** Waits for the writes that were asked for, also when one of them fails. */
  async settle(): Promise<void> {
    await this.#written;
  }

  /** Puts a file that cannot be understood aside, so that the next write does not lose it. */
  async setAside(): Promise<void> {
    await rename(this.#path, `${this.#path}.unreadable`);
  }
}
