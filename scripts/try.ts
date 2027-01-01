/**
 * Runs the app to try it by hand, with two systems that stand in for Plexara, or with the real ones
 * whose addresses it is given. A real portal that has no support for the app yet gets it from a
 * stand-in before it, on this computer. The app is the same in both cases, and what it stored is
 * deleted when it ends.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readlink, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as wait } from 'node:timers/promises';

import { startStandIn } from '../test/stand-in/server.ts';
import type { StandIn } from '../test/stand-in/server.ts';

const electron = createRequire(import.meta.url)('electron') as unknown as string;
const directory = await mkdtemp(join(tmpdir(), 'plexara-desktop-try-'));
const isMac = process.platform === 'darwin';
const bundle = electron.slice(0, electron.indexOf('.app/') + '.app'.length);
const appArguments = [resolve('.'), `--user-data-dir=${directory}`];

/**
 * Starts a program of Electron in front of the others. On macOS that takes `open`: a program that a
 * terminal starts itself stays behind, and cannot come to the front in the session of some terminals.
 */
function launch(...programArguments: string[]) {
  return isMac
    ? spawn('open', ['-n', '-a', bundle, '--args', ...programArguments], { stdio: 'inherit' })
    : spawn(electron, programArguments, { stdio: 'ignore' });
}

/** Hands a link to the app that runs, as the browser does for an app that is installed. */
function openLink(link: string): void {
  if (isMac) spawn('open', ['-a', bundle, link], { stdio: 'inherit' });
  else launch(...appArguments, link);
}

/** Starts the app, and gives its process. `open` ends at once, so the app's own lock names it. */
async function startApp(): Promise<number> {
  const started = launch(...appArguments);
  if (!isMac && started.pid !== undefined) return started.pid;
  for (let tries = 0; tries < 100; tries += 1) {
    const lock = await readlink(join(directory, 'SingletonLock')).catch(() => '');
    const pid = Number(/-(\d+)$/.exec(lock)?.[1]);
    if (pid > 0) return pid;
    await wait(200);
  }
  throw new Error('the app did not start');
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

/**
 * The window gives the cookies over a socket, never on the disk. On macOS and Linux only this person
 * can open it. On Windows another one could take its place in the line, and would learn nothing.
 */
async function signIn(origin: string): Promise<string[]> {
  const name = randomUUID();
  const path =
    process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(directory, name.slice(0, 8));
  const server = createServer().listen(path);
  await once(server, 'listening');
  launch(resolve('build/try-sign-in.js'), `--user-data-dir=${join(directory, name)}`, origin, path);
  const [socket] = (await once(server, 'connection')) as [Socket];
  server.close();
  // It ends with the program, so the link that follows cannot reach the wrong one.
  const cookies = await text(socket).catch(() => '');
  if (cookies === '') throw new Error('the sign-in window was closed');
  return JSON.parse(cookies) as string[];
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
    system.openLink = openLink;
    console.log(`  ${system.origin}/portal/desktop  ${addresses[place] ?? ''}`);
  }
  // From the start, because the app is no child of this program and would stay.
  const stopping = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      stopping.abort();
    });
  }
  const app = await startApp();
  const stop = () => process.kill(app);
  if (stopping.signal.aborted) stop();
  else stopping.signal.addEventListener('abort', stop);
  while (isRunning(app)) await wait(300);
}

try {
  await run();
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit();
