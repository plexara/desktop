/** Whether the release workflow has a certificate. It has to say so, and never by leaving it out. */
export function hasCertificate(name: 'SIGNS_MAC' | 'SIGNS_WINDOWS'): boolean {
  const value = process.env[name];
  if (value !== 'true' && value !== 'false') throw new Error(`${name} is not true or false`);
  return value === 'true';
}
