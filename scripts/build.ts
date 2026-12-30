import { cp, rm } from 'node:fs/promises';

import { build } from 'esbuild';

await rm('dist', { recursive: true, force: true });
await build({
  entryPoints: ['src/main/main.ts'],
  outfile: 'dist/main.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24', // the Node.js inside Electron, not the one that runs this script
  external: ['electron'],
  sourcemap: 'linked',
  logLevel: 'warning',
});
await cp('src/page', 'dist/page', { recursive: true });
