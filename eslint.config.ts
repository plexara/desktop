import eslint from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

/** Refuses `name: value`, and `name` with anything that is not written out as true or false. */
function forbidOption(name: string, value: boolean) {
  return [
    {
      selector: `Property[key.name="${name}"]:not([value.value=${String(!value)}])`,
      message: `${name} has to be ${String(!value)}. See docs/threat-model.md.`,
    },
  ];
}

export default defineConfig(
  globalIgnores(['build/', 'dist/', 'release/', 'coverage/', 'test-results/']),
  eslint.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: { complexity: ['error', 10], 'max-depth': ['error', 3] },
  },
  {
    // The protections of docs/threat-model.md. A comment cannot turn these off: a change to one is
    // a change to this file.
    files: ['src/**/*.ts'],
    linterOptions: { noInlineConfig: true },
    rules: {
      'no-restricted-syntax': [
        'error',
        ...forbidOption('sandbox', false),
        ...forbidOption('contextIsolation', false),
        ...forbidOption('webSecurity', false),
        ...forbidOption('nodeIntegration', true),
        ...forbidOption('nodeIntegrationInWorker', true),
        ...forbidOption('nodeIntegrationInSubFrames', true),
        ...forbidOption('allowRunningInsecureContent', true),
        ...forbidOption('experimentalFeatures', true),
        ...forbidOption('webviewTag', true),
        ...forbidOption('bypassCSP', true),
        {
          selector:
            'Literal[value=/^(certificate-error|(--)?(no-sandbox|disable-web-security|ignore-certificate-errors.*|allow-insecure-localhost))$/]',
          message: 'This passes a certificate error or turns a protection of Chromium off.',
        },
        {
          selector: 'MemberExpression[property.name="setCertificateVerifyProc"]',
          message: 'Certificates are judged by the operating system only.',
        },
      ],
    },
  },
);
