/**
 * The public halves of the keys that sign releases, in PEM. The other half is only in the release
 * environment on GitHub. An app takes no update that was signed with a key that it does not have,
 * and without any key it takes none. docs/releasing.md says how to make the first one and how to
 * change it.
 */
export const releaseKeys: readonly string[] = [
  `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAPipY+XoSVx10Wrb9rrnOqiUeZQSh0XjOm2nJ5XABgk4=
-----END PUBLIC KEY-----
`,
];
