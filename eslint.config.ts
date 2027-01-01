import eslint from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

/** Refuses `name` with anything but `required` written out, as an option or as an assignment. */
function requireOption(name: string, required: boolean) {
  const message = `${name} has to be ${String(required)}. See docs/threat-model.md.`;
  return [
    { selector: `Property[key.name="${name}"]:not([value.value=${String(required)}])`, message },
    { selector: `Property[key.value="${name}"]:not([value.value=${String(required)}])`, message },
    { selector: `AssignmentExpression[left.property.name="${name}"]`, message },
    { selector: `AssignmentExpression[left.property.value="${name}"]`, message },
  ];
}

const chromiumSwitches =
  '/^(--)?(no-sandbox|disable-.*sandbox|disable-web-security|disable-site-isolation-trials|ignore-certificate-errors.*|allow-insecure-localhost|remote-debugging-.*)$|^certificate-error$/';

const protections = [
  ...requireOption('sandbox', true),
  ...requireOption('contextIsolation', true),
  ...requireOption('webSecurity', true),
  ...requireOption('nodeIntegration', false),
  ...requireOption('nodeIntegrationInWorker', false),
  ...requireOption('nodeIntegrationInSubFrames', false),
  ...requireOption('allowRunningInsecureContent', false),
  ...requireOption('experimentalFeatures', false),
  ...requireOption('webviewTag', false),
  ...requireOption('bypassCSP', false),
  ...[`Literal[value=${chromiumSwitches}]`, `TemplateElement[value.raw=${chromiumSwitches}]`].map(
    (selector) => ({
      selector,
      message: 'This passes a certificate error or turns a protection of Chromium off.',
    }),
  ),
  {
    selector: 'MemberExpression[property.name="setCertificateVerifyProc"]',
    message: 'Certificates are judged by the operating system only.',
  },
];

/** What decides on permissions, windows and navigation is in one file, so that it is read there. */
const onlyInConfine = {
  selector:
    'MemberExpression[property.name=/^(setPermissionRequestHandler|setPermissionCheckHandler|setDevicePermissionHandler|setWindowOpenHandler|removeListener|removeAllListeners|off)$/]',
  message: 'Only src/main/confine.ts decides on permissions, windows and navigation.',
};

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
    files: ['src/**', 'scripts/release-signature.ts'],
    linterOptions: { noInlineConfig: true },
    rules: {
      'no-restricted-syntax': ['error', ...protections, onlyInConfine],
      'no-warning-comments': [
        'error',
        {
          terms: [
            'stryker',
            'v8 ignore',
            'c8 ignore',
            'istanbul ignore',
            'nosem',
            'gitleaks:allow',
          ],
          location: 'anywhere',
        },
      ],
    },
  },
  {
    files: ['src/main/confine.ts'],
    rules: { 'no-restricted-syntax': ['error', ...protections] },
  },
);
