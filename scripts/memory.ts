/**
 * Measures the memory of the app with one and with five systems, for docs/memory.md. The systems
 * are stand-ins, whose page is much smaller than that of a real portal.
 */
import { addSystem, findWindow, launch } from '../test/app/start.ts';
import { withDataDirectory } from '../test/launch.ts';
import { startStandIn } from '../test/stand-in/server.ts';

type App = Awaited<ReturnType<typeof launch>>;

/** Long enough for what a page needs only while it loads to be given back. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 10_000));

/** What each kind of process holds, in megabytes. Memory that they share counts in each of them. */
async function measure(app: App): Promise<string> {
  await pause();
  const held = await app.evaluate(({ app }) => {
    const all: Record<string, { count: number; size: number }> = {};
    for (const { type, memory } of app.getAppMetrics()) {
      const kind = (all[type] ??= { count: 0, size: 0 });
      kind.count += 1;
      // Windows counts what a process shares with nobody, which is what the others lack.
      kind.size += (memory.privateBytes ?? memory.workingSetSize) / 1024;
    }
    return all;
  });
  const sum = Object.values(held).reduce((all, { size }) => all + size, 0);
  const parts = Object.entries(held).map(
    ([type, { count, size }]) => `${String(count)} ${type} ${size.toFixed(0)}`,
  );
  return `${sum.toFixed(0)} MB (${parts.join(', ')})`;
}

async function run(count: number): Promise<void> {
  const systems = await Promise.all(
    Array.from({ length: count }, (_, place) => startStandIn(`System ${String(place + 1)}`)),
  );
  await withDataDirectory(async (directory) => {
    const app = await launch(directory);
    const page = await findWindow(app);
    for (const system of systems) await addSystem(app, page, system, 'System');
    console.log(`${String(count)} with the window: ${await measure(app)}`);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.close();
    });
    console.log(`${String(count)} without it: ${await measure(app)}`);
    await app.close();
  });
  await Promise.all(systems.map((system) => system.close()));
}

for (const count of [1, 5]) await run(count);
