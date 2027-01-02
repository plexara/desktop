import { describe, expect, it } from 'vitest';

import { readAction } from '../../src/main/actions.ts';

describe('readAction', () => {
  it.each([
    { do: 'select', id: 'a' },
    { do: 'tab-menu', id: 'a' },
    { do: 'more', ids: ['a', 'b'] },
    { do: 'rename', id: 'a', name: 'ACME' },
    { do: 'move', id: 'a', place: 2 },
    { do: 'add', name: 'ACME' },
    { do: 'find', address: 'data.example.com' },
    { do: 'start-adding' },
    { do: 'cancel' },
    { do: 'retry' },
    { do: 'sign-in' },
    { do: 'back' },
    { do: 'forward' },
  ])('reads $do, and leaves out what does not belong to it', (action) => {
    expect(readAction({ ...action, extra: true })).toEqual(action);
  });

  it.each([
    undefined,
    null,
    'select',
    [],
    {},
    { do: 'quit' },
    { do: 'quit', id: 'a', name: 'b', place: 1 },
    { do: 'select' },
    { do: 'tab-menu', id: 1 },
    { do: 'more', ids: 'a' },
    { do: 'more', ids: ['a', 1] },
    { do: 'rename', id: 'a' },
    { do: 'rename', name: 'a' },
    { do: 'move', id: 'a', place: 1.5 },
    { do: 'move', id: 'a', place: '1' },
    { do: 'move', place: 1 },
    { do: 'add', name: 1 },
    { do: 'find', address: 1 },
    { do: 'find', name: 'a' },
  ])('refuses %j', (message) => {
    expect(readAction(message)).toBeUndefined();
  });
});
