import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Runs `use` with an empty data directory, so a test never touches an installed app's data. */
export async function withDataDirectory(use: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'plexara-desktop-test-'));
  try {
    await use(directory);
  } finally {
    // Windows holds the files for a moment after the app has ended.
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

/** Arguments that keep a test out of the key store of the person who runs it. */
export function testArguments(dataDirectory: string): string[] {
  return [`--user-data-dir=${dataDirectory}`, '--use-mock-keychain', '--password-store=basic'];
}
