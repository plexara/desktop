/**
 * Runs the app to try it by hand, with two systems that stand in for Plexara, or with the real ones
 * whose addresses it is given. A real portal that has no support for the app yet gets it from a
 * stand-in before it, on this computer. The app is the same in both cases, and what it stored is
 * deleted when it ends.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startStandIn } from '../test/stand-in/server.ts';
import type { StandIn } from '../test/stand-in/server.ts';

const electron = createRequire(import.meta.url)('electron') as unknown as string;
const directory = await mkdtemp(join(tmpdir(), 'plexara-desktop-try-'));
const start = (...links: string[]) =>
  spawn(electron, ['.', `--user-data-dir=${directory}`, ...links], { stdio: 'ignore' });

async function signIn(origin: string): Promise<string[]> {
  const window = spawn(electron, ['build/try-sign-in.js', origin], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const [cookies] = (await Promise.race([
    once(window, 'message'),
    once(window, 'exit').then(() => Promise.reject(new Error('the sign-in window was closed'))),
  ])) as [string[]];
  return cookies;
}

async function startReal(address: string, place: number): Promise<StandIn> {
  const { origin, protocol } = new URL(address);
  if (protocol !== 'https:') throw new Error(`${address} is not an https address`);
  const answer = await fetch(`${origin}/api/v1/admin/public/branding`);
  const { name } = (await answer.json()) as { name: string };
  return startStandIn(name, 8801 + place, { origin, signIn: () => signIn(origin) });
}

async function run(): Promise<void> {
  const addresses = process.argv.slice(2);
  const systems = await Promise.all(
    addresses.length > 0
      ? addresses.map(startReal)
      : [startStandIn('ACME', 8801), startStandIn('Example', 8802)],
  );
  console.log('To add a system, open its setup page in your browser and press "Set up the app":');
  for (const [place, system] of systems.entries()) {
    system.openLink = (link) => start(link);
    console.log(`  ${system.origin}/portal/desktop  ${addresses[place] ?? ''}`);
  }
  const app = start();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => app.kill());
  await once(app, 'exit');
}

try {
  await run();
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit();
