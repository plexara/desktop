import { defineConfig } from '@playwright/test';

export default defineConfig({
  forbidOnly: process.env['CI'] !== undefined,
  reporter: 'list',
  projects: [
    { name: 'app', testDir: 'test/app' },
    { name: 'package', testDir: 'test/package' },
  ],
});
