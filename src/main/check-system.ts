import { readAnswer } from './answer.ts';
import { ask, brandingAddress } from './branding.ts';
import type { Fetch } from './branding.ts';
import { isObject } from './json.ts';
import type { JsonObject } from './json.ts';

/** What the app found at an address before it adds it. */
export type SystemCheck = 'ready' | 'unreachable' | 'insecure' | 'not-plexara' | 'too-old' | 'off';

export async function checkSystem(origin: string, fetch: Fetch): Promise<SystemCheck> {
  try {
    const answer = await ask(fetch, brandingAddress(origin));
    // A gateway answers these for a system that is down.
    if (answer.status >= 502 && answer.status <= 504) return 'unreachable';
    return answer.ok ? judge(await readAnswer(answer)) : 'not-plexara';
  } catch (error) {
    return isCertificateError(error) ? 'insecure' : 'unreachable';
  }
}

/** Chromium names every fault of a certificate like this. */
export function isCertificateError(error: unknown): boolean {
  return String(error).includes('ERR_CERT_');
}

function judge(branding: JsonObject | undefined): SystemCheck {
  if (typeof branding?.['portal_title'] !== 'string') return 'not-plexara';
  const desktop = branding['desktop'];
  // A later version of the contract adds to this one and does not break it.
  if (!isObject(desktop) || typeof desktop['version'] !== 'number') return 'too-old';
  return desktop['enabled'] === true ? 'ready' : 'off';
}
