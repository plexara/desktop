/** Fails when Electron no longer supports the major version the app is built with. */
import { readFile } from 'node:fs/promises';

const supported = 3; // the newest majors, as https://www.electronjs.org/docs/latest/tutorial/electron-timelines says

const { devDependencies } = JSON.parse(await readFile('package.json', 'utf8')) as {
  devDependencies: { electron: string };
};
const answer = await fetch('https://registry.npmjs.org/-/package/electron/dist-tags');
if (!answer.ok) throw new Error(`the npm registry answered ${String(answer.status)}`);
const { latest } = (await answer.json()) as { latest: string };
const [own, newest] = [devDependencies.electron, latest].map((it) => Number(it.split('.')[0]));
if (own === undefined || newest === undefined || !(own > newest - supported)) {
  console.error(
    `Electron ${devDependencies.electron} has no support any more. The newest is ${latest}.`,
  );
  process.exitCode = 1;
} else {
  console.log(`Electron ${devDependencies.electron} is supported. The newest is ${latest}.`);
}
