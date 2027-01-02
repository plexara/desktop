import { app, systemPreferences } from 'electron';

/**
 * macOS guesses the language of what it checks. Chromium marks a word by its whole sentence, but
 * asks for suggestions with the word alone, which can look like a right one of another language:
 * then it is red and the menu suggests nothing. So where English is the only language of the
 * computer, it is the only one that is checked. Another language is then marked as wrong, until the
 * person adds it in the settings of the computer. With other languages nothing changes: without the
 * guess, macOS would check one that it has no dictionary for as English, and mark the English that
 * many people write beside their own. Chromium corrected this in December 2026, and it can go when
 * Electron has that: https://crbug.com/40847819
 */
export function checkOnlyEnglish(): void {
  if (process.platform !== 'darwin') return;
  const languages = new Set(app.getPreferredSystemLanguages().map((tag) => tag.split('-')[0]));
  if (languages.size !== 1 || !languages.has('en')) return;
  // Not stored, and what the person chose in the settings of the computer goes before it.
  systemPreferences.registerDefaults({ NSSpellCheckerAutomaticallyIdentifiesLanguages: false });
}
