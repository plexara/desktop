import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts'],
    coverage: {
      include: ['src/main/**/*.{ts,mts,cts}'],
      exclude: ['src/main/main.ts'], // starts the app: covered by test/app
      thresholds: { perFile: true, branches: 90, functions: 90, lines: 90, statements: 90 },
    },
  },
});
