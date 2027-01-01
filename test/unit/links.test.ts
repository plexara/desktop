import { describe, expect, it } from 'vitest';

import { readAddress, readLink, readName, readOrigin } from '../../src/main/links.ts';

const connect = (url: string, rest = '') =>
  `plexara://connect?v=1&url=${encodeURIComponent(url)}${rest}`;
const origin = 'https://data.example.com';

describe('readOrigin', () => {
  it('takes http from this computer in development, and no other scheme', () => {
    expect(readOrigin('http://127.0.0.1:8080', true)).toBe('http://127.0.0.1:8080');
    expect(readOrigin('http://localhost', true)).toBe('http://localhost');
    expect(readOrigin('http://127.0.0.1:8080', false)).toBeUndefined();
    expect(readOrigin('ftp://localhost', true)).toBeUndefined();
    expect(readOrigin('ws://127.0.0.1', true)).toBeUndefined();
    expect(readOrigin(undefined, true)).toBeUndefined();
  });
});

describe('readLink', () => {
  it.each([
    ['the form of the contract', connect(origin, '&name=ACME'), origin, 'ACME'],
    [
      'a name with spaces, signs and other letters',
      connect(origin, '&name=A%20%26%20%C3%9C%20%E6%97%A5%E6%9C%AC'),
      origin,
      'A & Ü 日本',
    ],
    [
      'a port',
      connect('https://data.example.com:8443'),
      'https://data.example.com:8443',
      'data.example.com:8443',
    ],
    [
      'a slash that a system added',
      'plexara://connect/?v=1&url=https%3A%2F%2Fdata.example.com%2F',
      origin,
      'data.example.com',
    ],
    ['a parameter of a later version', connect(origin, '&name=ACME&more=1'), origin, 'ACME'],
    ['a host in capitals', connect('HTTPS://DATA.EXAMPLE.COM', '&name=ACME'), origin, 'ACME'],
    [
      'a host in other letters, in the form that cannot mislead',
      connect('https://dаta.example.com'),
      'https://xn--dta-6cd.example.com',
      'xn--dta-6cd.example.com',
    ],
  ])('reads %s', (_case, link, expected, name) => {
    expect(readLink(link, false)).toEqual({ kind: 'connect', origin: expected, name });
  });

  it('reads the return from a sign-in', () => {
    const link = `plexara://auth?v=1&url=${encodeURIComponent(origin)}&state=s-1_~.&code=c-2`;

    expect(readLink(link, false)).toEqual({ kind: 'auth', origin, state: 's-1_~.', code: 'c-2' });
  });

  it.each([
    ['nothing', ''],
    ['no link', 'data.example.com'],
    ['another scheme', `https://connect?v=1&url=${encodeURIComponent(origin)}`],
    ['another action', `plexara://remove?v=1&url=${encodeURIComponent(origin)}`],
    ['no version', `plexara://connect?url=${encodeURIComponent(origin)}`],
    ['another version', `plexara://connect?v=2&url=${encodeURIComponent(origin)}`],
    ['no address', 'plexara://connect?v=1'],
    ['two addresses', connect(origin, '&url=https%3A%2F%2Fother.example.com')],
    ['two versions', connect(origin, '&v=1')],
    ['a path in the link', `plexara://connect/x?v=1&url=${encodeURIComponent(origin)}`],
    ['a user in the link', `plexara://a@connect?v=1&url=${encodeURIComponent(origin)}`],
    ['a fragment in the link', connect(origin, '#x')],
    ['http', connect('http://data.example.com')],
    ['http on this computer', connect('http://127.0.0.1:8080')],
    ['a file', connect('file:///etc/passwd')],
    ['a script', connect('javascript:alert(1)')],
    ['a user name', connect('https://plexara.io@data.example.com')],
    ['a password', connect('https://:secret@data.example.com')],
    ['a path', connect('https://data.example.com/portal/')],
    ['a query', connect('https://data.example.com?x=1')],
    ['a fragment', connect('https://data.example.com#x')],
    ['no host', connect('https://')],
    ['a link that is too long', connect(origin, `&name=${'a'.repeat(2048)}`)],
    ['a sign-in without a state', `plexara://auth?v=1&url=${encodeURIComponent(origin)}&code=c`],
    ['a sign-in without a code', `plexara://auth?v=1&url=${encodeURIComponent(origin)}&state=s`],
    ['two states', `plexara://auth?v=1&url=${encodeURIComponent(origin)}&state=s&state=t&code=c`],
    [
      'a code with a line break',
      `plexara://auth?v=1&url=${encodeURIComponent(origin)}&state=s&code=c%0Ad`,
    ],
    [
      'a code that is too long',
      `plexara://auth?v=1&url=${encodeURIComponent(origin)}&state=s&code=${'c'.repeat(513)}`,
    ],
  ])('refuses %s', (_case, link) => {
    expect(readLink(link, false)).toBeUndefined();
  });

  it('reads a link of the longest length and refuses one more character', () => {
    const link = connect(origin, '&name=').padEnd(2048, 'a');

    expect(readLink(link, false)).toBeDefined();
    expect(readLink(`${link}a`, false)).toBeUndefined();
  });

  it.each(['http://127.0.0.1:8080', 'http://localhost:8080'])('reads %s in development', (url) => {
    expect(readLink(connect(url), true)).toMatchObject({ origin: url });
  });

  it('refuses http to another computer in development too', () => {
    expect(readLink(connect('http://127.0.0.1.example.com'), true)).toBeUndefined();
  });
});

describe('readAddress', () => {
  it.each([
    'data.example.com',
    '  data.example.com\n',
    'DATA.example.com/',
    'https://data.example.com',
    'HTTPS://data.example.com/portal/inbox?item=7#a',
    'data.example.com/portal/desktop',
    'data.example.com:443',
    'https:/data.example.com/portal/',
  ])('finds the system of %j', (text) => {
    expect(readAddress(text, false)).toBe('https://data.example.com');
  });

  it('keeps a port, and shows letters that only look alike', () => {
    expect(readAddress('data.example.com:8443/portal/', false)).toBe(
      'https://data.example.com:8443',
    );
    expect(readAddress('d\u0430ta.example.com', false)).toMatch(/^https:\/\/xn--/);
  });

  it.each([
    '',
    '   ',
    'our data',
    'http://data.example.com',
    'http://localhost:8080',
    'javascript:alert(1)',
    'javascript://data.example.com/%0aalert(1)',
    'file:///etc/passwd',
    'file:/etc/passwd',
    'mailto:a@data.example.com',
    'blob:https://data.example.com/a',
    'view-source:https://data.example.com',
    'plexara://connect?v=1&url=https%3A%2F%2Fdata.example.com',
    'https://data.example.com@evil.example',
    'data.example.com@evil.example',
    ':a@data.example.com',
    'data.example.com/'.padEnd(2049, 'a'),
  ])('refuses %j', (text) => {
    expect(readAddress(text, false)).toBeUndefined();
  });

  it('reads an address of the longest length', () => {
    expect(readAddress('data.example.com/'.padEnd(2048, 'a'), false)).toBe(
      'https://data.example.com',
    );
  });

  it('reads this computer in development', () => {
    expect(readAddress('http://localhost:8080/portal/', true)).toBe('http://localhost:8080');
    expect(readAddress('http://data.example.com', true)).toBeUndefined();
  });
});

describe('readName', () => {
  it.each([
    ['AC\u0000ME\nData', 'AC ME Data'],
    ['ACME \u202egpj.exe', 'ACME gpj.exe'],
    ['  ACME \t Labs ', 'ACME Labs'],
    ['', 'data.example.com'],
    [null, 'data.example.com'],
    ['\u2067 \u0007', 'data.example.com'],
    ['\u200b\u200d\ufeff', 'data.example.com'],
    ['\u3164\u2800 \u0301', 'data.example.com'],
    ['\u200b1', '\u200b1'],
    ['x'.repeat(61), 'x'.repeat(60)],
    ['😀'.repeat(61), '😀'.repeat(60)],
    [`${'x'.repeat(59)} y`, 'x'.repeat(59)],
  ])('makes %j safe', (name, expected) => {
    expect(readName(name, origin)).toBe(expected);
  });
});
