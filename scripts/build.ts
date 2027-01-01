import { cp, rm } from 'node:fs/promises';

import { build } from 'esbuild';
import type { BuildOptions } from 'esbuild';

const shared: BuildOptions = { bundle: true, sourcemap: 'linked', logLevel: 'warning' };

await rm('dist', { recursive: true, force: true });
await Promise.all([
  build({
    ...shared,
    entryPoints: ['src/main/main.ts'],
    outfile: 'dist/main.js',
    platform: 'node',
    format: 'esm',
    target: 'node24', // the Node.js inside Electron, not the one that runs this script
    external: ['electron'],
    // Libraries that are no modules look for this function.
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
  }),
  ...['preload', 'portal-preload'].map((name) =>
    build({
      ...shared,
      entryPoints: [`src/page/${name}.ts`],
      outfile: `dist/${name}.cjs`,
      format: 'cjs', // a sandboxed preload cannot be a module
      external: ['electron'],
    }),
  ),
  build({
    ...shared,
    entryPoints: ['src/page/page.ts'],
    outfile: 'dist/page/page.js',
    format: 'iife',
  }),
  cp('assets/icon.png', 'dist/icon.png'), // for the icon beside the clock
  cp('assets/plexara-mark.svg', 'dist/page/mark.svg'),
  ...['index.html', 'style.css'].map((name) => cp(`src/page/${name}`, `dist/page/${name}`)),
]);
