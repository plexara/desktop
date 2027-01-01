import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts'],
    coverage: {
      // The other scripts of the pages need a real page: covered by test/app.
      include: [
        'src/{main,shared}/**/*.{ts,mts,cts}',
        'src/page/portal-preload.ts',
        'scripts/release-signature.ts',
      ],
      exclude: ['src/main/main.ts'], // starts the app: covered by test/app
      thresholds: { perFile: true, branches: 90, functions: 90, lines: 90, statements: 90 },
    },
  },
});
