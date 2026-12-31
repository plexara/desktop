/** A `plexara://` link that was read. Anybody can open one, so nothing in it is trusted. */
export type Link =
  | { kind: 'connect'; origin: string; name: string }
  | { kind: 'auth'; origin: string; state: string; code: string };

const maxLinkLength = 2048;
const maxNameLength = 60;
const token = /^[\w.~-]{1,512}$/;

/** What a name must not hold: control characters, and those that reverse the text after them. */
const unsafeInName = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/** What can be seen. A name of joiners and other marks without a letter looks like no name. */
const visible = /[^\p{Default_Ignorable_Code_Point}\p{Cf}\p{M}\s\u2800]/u;

export function readLink(text: string, allowLoopback: boolean): Link | undefined {
  if (text.length > maxLinkLength) return undefined;
  const link = URL.parse(text);
  if (link?.protocol !== 'plexara:' || !isBare(link)) return undefined;
  if (readOnce(link.searchParams, 'v') !== '1') return undefined;
  const origin = readOrigin(readOnce(link.searchParams, 'url'), allowLoopback);
  if (origin === undefined) return undefined;
  if (link.host === 'auth') return readAuth(link.searchParams, origin);
  if (link.host !== 'connect') return undefined;
  return { kind: 'connect', origin, name: readName(link.searchParams.get('name'), origin) };
}

/** Makes a name safe to show, or gives the host when nothing of it is left. */
export function readName(name: string | null, origin: string): string {
  const clean = (name ?? '').replace(unsafeInName, ' ').replace(/\s+/g, ' ').trim();
  const short = Array.from(clean).slice(0, maxNameLength).join('').trim();
  return visible.test(short) ? short : new URL(origin).host;
}

/** The origin of an address that is `https` and nothing more. */
export function readOrigin(text: string | undefined, allowLoopback: boolean): string | undefined {
  const url = URL.parse(text ?? '');
  if (url === null || !isBare(url) || url.search !== '') return undefined;
  const loopback = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  return url.protocol === 'https:' || (allowLoopback && loopback) ? url.origin : undefined;
}

function readAuth(parameters: URLSearchParams, origin: string): Link | undefined {
  const state = readOnce(parameters, 'state') ?? '';
  const code = readOnce(parameters, 'code') ?? '';
  return token.test(state) && token.test(code) ? { kind: 'auth', origin, state, code } : undefined;
}

/** No user name, password, path or fragment. Some systems add a slash to a link they pass on. */
function isBare(url: URL): boolean {
  return url.username + url.password + url.hash === '' && ['', '/'].includes(url.pathname);
}

/** A value given twice could be read in one way here and in another elsewhere. */
function readOnce(parameters: URLSearchParams, name: string): string | undefined {
  const values = parameters.getAll(name);
  return values.length === 1 ? values[0] : undefined;
}
