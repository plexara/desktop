import { readAnswer, readAtMost } from './answer.ts';
import type { JsonObject } from './json.ts';

export type Fetch = (address: string, options: RequestInit) => Promise<Response>;

/** An image that a system names as its logo. */
export interface Logo {
  type: string;
  data: Buffer<ArrayBuffer>;
}

const patience = 15_000;
const maxLogoLength = 1024 * 1024; // the limit of the platform
const imageTypes = /^image\/(svg\+xml|png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon)$/;

/** Asks for something public. It sends no cookies and goes nowhere else than it was told. */
export function ask(fetch: Fetch, address: string): Promise<Response> {
  return fetch(address, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(patience),
  });
}

export function brandingAddress(origin: string): string {
  return `${origin}/api/v1/admin/public/branding`;
}

/** The logo for a light or a dark tab bar, or nothing when there is none to use. */
export async function fetchLogo(
  origin: string,
  isDark: boolean,
  fetch: Fetch,
): Promise<Logo | undefined> {
  try {
    const branding = await readAnswer(await ask(fetch, brandingAddress(origin)));
    const address = branding && findLogo(branding, origin, isDark);
    return address === undefined ? undefined : await readLogo(await ask(fetch, address));
  } catch {
    return undefined;
  }
}

/** Chooses as the portal does. The logo may be at another host, over HTTPS. */
function findLogo(branding: JsonObject, origin: string, isDark: boolean): string | undefined {
  const themed = branding[isDark ? 'portal_logo_dark' : 'portal_logo_light'];
  const address = [themed, branding['portal_logo']].find(
    (it) => typeof it === 'string' && it !== '',
  );
  const url = URL.parse((address ?? 'about:blank') as string, origin);
  return url?.protocol === 'https:' || url?.origin === origin ? url.href : undefined;
}

async function readLogo(answer: Response): Promise<Logo | undefined> {
  const type = answer.headers.get('Content-Type')?.split(';')[0] ?? '';
  if (!answer.ok || !imageTypes.test(type)) return undefined;
  const data = await readAtMost(answer, maxLogoLength);
  return data && { type, data };
}
