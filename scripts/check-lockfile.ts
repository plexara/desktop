/**
 * Checks that every package in the lock file comes from the address the npm registry has for its
 * name and version. `npm ci` installs what the lock file points at and `npm audit signatures` asks
 * about the name only, so an entry that points at another package passes both.
 */
import { readFile } from 'node:fs/promises';

interface Entry {
  name?: string;
  version?: string;
  resolved?: string;
  integrity?: string;
}

const lock = JSON.parse(await readFile('package-lock.json', 'utf8')) as {
  packages: Record<string, Entry>;
};

const wrong = Object.entries(lock.packages).filter(([path, entry]) => {
  if (path === '') return false; // this project
  const name = entry.name ?? path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
  const file = `${name.slice(name.indexOf('/') + 1)}-${entry.version ?? ''}.tgz`;
  return (
    // An alias installs one package under the name of another. None is needed here.
    entry.name !== undefined ||
    entry.resolved !== `https://registry.npmjs.org/${name}/-/${file}` ||
    !/^sha512-[\w+/]{86}==$/.test(entry.integrity ?? '')
  );
});

for (const [path, entry] of wrong) {
  console.error(`${path}: ${entry.resolved ?? 'no address'} ${entry.integrity ?? 'no hash'}`);
}
if (wrong.length > 0) process.exitCode = 1;
