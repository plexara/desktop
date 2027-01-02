import { describe, expect, it } from 'vitest';

import { describeShell } from '../../src/main/shell-state.ts';
import type { ShellFacts } from '../../src/main/shell-state.ts';

const acme = { id: '0a000000', origin: 'https://data.example.com', name: 'acme' };
const other = { id: '07000000', origin: 'https://example.org:8443', name: '😀 Other' };
const describeWith = (facts: Partial<ShellFacts>) =>
  describeShell({
    platform: 'darwin',
    systems: [acme, other],
    phases: new Map(),
    unread: new Map([[other.id, 3]]),
    moves: new Map([[acme.id, ['back']]]),
    logos: new Map([[acme.id, 'logo/1']]),
    activeId: acme.id,
    renamingId: undefined,
    offer: undefined,
    typed: undefined,
    ...facts,
  });

describe('describeShell', () => {
  it('describes the tabs', () => {
    const state = describeWith({ renamingId: other.id });
    expect(state.platform).toBe('darwin');
    expect(state.tabs).toEqual([
      {
        id: acme.id,
        name: 'acme',
        logo: 'logo/1',
        isActive: true,
        isRenaming: false,
        unread: 0,
      },
      {
        id: other.id,
        name: '😀 Other',
        logo: 'mark.svg',
        isActive: false,
        isRenaming: true,
        unread: 3,
      },
    ]);
  });

  it('has tabs only when there is something to choose', () => {
    const offer = { origin: 'https://new.example.com', name: 'New', isTyped: false };
    const none = { systems: [], activeId: undefined };
    expect(describeWith(none).bar).toBe('title');
    expect(describeWith({ ...none, offer }).bar).toBe('title');
    expect(describeWith({ systems: [acme] }).bar).toBe('title');
    expect(describeWith({ systems: [acme], offer }).bar).toBe('tabs');
    expect(describeWith({}).bar).toBe('tabs');
  });

  it('describes the active system', () => {
    const [tab] = describeWith({}).tabs;
    const host = 'data.example.com';
    expect(describeWith({}).screen).toEqual({ kind: 'loading', tab, host });
    for (const kind of ['open', 'waiting', 'signed-out'] as const) {
      const phases = new Map([[acme.id, { kind }]]);
      expect(describeWith({ phases }).screen).toEqual({ kind, tab, host });
    }
    const phases = new Map([[acme.id, { kind: 'problem', problem: 'crashed' } as const]]);
    expect(describeWith({ phases }).screen).toEqual({
      kind: 'problem',
      problem: 'crashed',
      name: 'acme',
      host,
    });
    expect(describeWith({ activeId: other.id }).screen).toMatchObject({ host: 'example.org:8443' });
  });

  it('says where the page goes, while it is in sight', () => {
    const phases = new Map([acme, other].map(({ id }) => [id, { kind: 'open' } as const]));
    expect(describeWith({ phases }).moves).toEqual(['back']);
    expect(describeWith({ phases, activeId: other.id }).moves).toEqual([]);
    expect(describeWith({ phases, typed: { address: '', isWrong: false } }).moves).toEqual([]);
    expect(describeWith({}).moves).toEqual([]);
  });

  it('describes the first start', () => {
    const none = { systems: [], activeId: undefined };
    expect(describeWith(none).screen).toEqual({ kind: 'first-start', address: '', isWrong: false });
    const typed = { address: 'our data', isWrong: true };
    expect(describeWith({ ...none, typed }).screen).toEqual({ kind: 'first-start', ...typed });
  });

  it('asks for an address in the place of the active system', () => {
    const typed = { address: '', isWrong: false };
    const state = describeWith({ typed });
    expect(state.screen).toEqual({ kind: 'address', ...typed });
    expect(state.tabs.map((tab) => tab.isActive)).toEqual([false, false]);
    expect(describeWith({ systems: [acme], typed }).bar).toBe('title'); // it is no tab
  });

  it('shows an offer in the place of the active system', () => {
    const offer = { origin: 'https://new.example.com', name: 'New', isTyped: false };
    const screen = { kind: 'confirm', host: 'new.example.com', name: 'New', isTyped: false };
    const state = describeWith({ offer });
    expect(state.screen).toEqual({ ...screen, isChecking: false });
    expect(state.tabs.map((tab) => tab.isActive)).toEqual([false, false]);
    for (const check of ['checking', 'ready'] as const) {
      expect(describeWith({ offer: { ...offer, check } }).screen).toEqual({
        ...screen,
        isChecking: true,
      });
    }
    for (const check of ['unreachable', 'insecure', 'not-plexara', 'too-old', 'off'] as const) {
      expect(describeWith({ offer: { ...offer, check } }).screen).toEqual({
        kind: 'problem',
        problem: `add-${check}`,
        name: 'New',
        host: 'new.example.com',
      });
    }
  });
});
