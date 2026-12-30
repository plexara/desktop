import { isObject, readObject } from './json.ts';

/** What the app found at an address before it adds it. */
export type SystemCheck = 'ready' | 'unreachable' | 'insecure' | 'not-plexara' | 'too-old' | 'off';

const maxAnswerLength = 64 * 1024;
const patience = 15_000;

export async function checkSystem(
  origin: string,
  fetch: (address: string, options: RequestInit) => Promise<Response>,
): Promise<SystemCheck> {
  let text: string;
  try {
    const answer = await fetch(`${origin}/api/v1/admin/public/branding`, {
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(patience),
    });
    // A gateway answers these for a system that is down.
    if (answer.status >= 502 && answer.status <= 504) return 'unreachable';
    if (!answer.ok) return 'not-plexara';
    text = await readStart(answer);
  } catch (error) {
    return isCertificateError(error) ? 'insecure' : 'unreachable';
  }
  return judge(text);
}

/** Chromium names every fault of a certificate like this. */
export function isCertificateError(error: unknown): boolean {
  return String(error).includes('ERR_CERT_');
}

function judge(text: string): SystemCheck {
  const branding = readObject(text);
  if (typeof branding?.['portal_title'] !== 'string') return 'not-plexara';
  const desktop = branding['desktop'];
  // A later version of the contract adds to this one and does not break it.
  if (!isObject(desktop) || typeof desktop['version'] !== 'number') return 'too-old';
  return desktop['enabled'] === true ? 'ready' : 'off';
}

/** Reads no more than an answer of this kind can be, whatever the server sends. */
async function readStart(answer: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of (answer.body ?? []) as AsyncIterable<Uint8Array>) {
    length += chunk.length;
    if (length > maxAnswerLength) return '';
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}
