import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import { checkOnlyEnglish } from '../../src/main/spelling.ts';
import { app, resetElectron, systemPreferences } from './electron.ts';

vi.mock('electron', () => import('./electron.ts'));

beforeEach(() => {
  resetElectron();
});

it.each<[NodeJS.Platform, string[], boolean]>([
  ['darwin', ['en-US'], true],
  ['darwin', ['en-US', 'en-GB', 'en'], true],
  ['darwin', ['en-US', 'de-DE'], false],
  ['darwin', ['hr-HR'], false],
  ['darwin', [], false],
  ['win32', ['en-US'], false],
  ['linux', ['en-US'], false],
])('on %s with %j, checks only English: %s', (platform, languages, isOnly) => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  app.languages = languages;
  checkOnlyEnglish();
  expect(systemPreferences.registerDefaults.mock.calls).toEqual(
    isOnly ? [[{ NSSpellCheckerAutomaticallyIdentifiesLanguages: false }]] : [],
  );
});
