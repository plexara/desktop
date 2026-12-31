import { WholeFile } from './file.ts';
import { readObject } from './json.ts';

/** What the operating system's key store does, or nothing where there is none to trust. */
export interface Cipher {
  encrypt(text: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}

/**
 * Keeps the renewal credential of each system, encrypted. Without a cipher they stay in memory and
 * end with the app.
 */
export class Vault {
  readonly #file: WholeFile;
  readonly #cipher: Cipher | undefined;
  readonly #credentials: Map<string, string>;
  #saved: Promise<unknown> = Promise.resolve();

  private constructor(
    file: WholeFile,
    cipher: Cipher | undefined,
    credentials: Map<string, string>,
  ) {
    this.#file = file;
    this.#cipher = cipher;
    this.#credentials = credentials;
  }

  static async load(path: string, cipher: Cipher | undefined): Promise<Vault> {
    const file = new WholeFile(path);
    const credentials = new Map<string, string>();
    if (cipher !== undefined) {
      const content = readObject((await file.read()) ?? '{}') ?? {};
      for (const [id, data] of Object.entries(content)) {
        const credential = await decrypt(cipher, data);
        if (credential !== undefined) credentials.set(id, credential);
      }
    }
    return new Vault(file, cipher, credentials);
  }

  get(id: string): string | undefined {
    return this.#credentials.get(id);
  }

  async set(id: string, credential: string): Promise<void> {
    this.#credentials.set(id, credential);
    await this.#save();
  }

  async delete(id: string): Promise<void> {
    if (this.#credentials.delete(id)) await this.#save();
  }

  /** Waits for the writes that were asked for, also when one of them fails. */
  async settle(): Promise<void> {
    await this.#saved;
  }

  /** One after the other, so that the last state is the one that stays. */
  #save(): Promise<void> {
    const saved = this.#saved.then(() => this.#write());
    this.#saved = saved.catch(() => undefined);
    return saved;
  }

  async #write(): Promise<void> {
    const cipher = this.#cipher;
    if (cipher === undefined) return;
    const entries = await Promise.all(
      [...this.#credentials].map(async ([id, credential]) => {
        const data = await cipher.encrypt(credential);
        return [id, data.toString('base64')] as const;
      }),
    );
    await this.#file.write(JSON.stringify(Object.fromEntries(entries)));
  }
}

/** A key store that was reset cannot read what it wrote. The person signs in again. */
async function decrypt(cipher: Cipher, data: unknown): Promise<string | undefined> {
  try {
    return await cipher.decrypt(Buffer.from(data as string, 'base64'));
  } catch {
    return undefined;
  }
}
