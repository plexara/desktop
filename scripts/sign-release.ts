/** Signs the release in the folder it is given, with the key in RELEASE_KEY. */
import { releaseKeys } from '../src/main/release-key.ts';
import { signRelease } from './release-signature.ts';
import { hasCertificate } from './certificates.ts';

const [folder = '', version = ''] = process.argv.slice(2);
const key = process.env['RELEASE_KEY'] ?? '';
if (key === '') throw new Error('RELEASE_KEY is not set');
const hasMac = hasCertificate('SIGNS_MAC');
const signed = await signRelease({ folder, version, key, releaseKeys, hasMac });
console.log(`signed ${signed.join(', ')}`);
