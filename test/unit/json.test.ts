import { expect, it } from 'vitest';

import { readObject } from '../../src/main/json.ts';

it('reads an object and nothing else', () => {
  expect(readObject('{"a":1}')).toEqual({ a: 1 });
  for (const text of ['', '{', '[]', 'null', '1', '"a"'])
    expect(readObject(text), text).toBeUndefined();
});
