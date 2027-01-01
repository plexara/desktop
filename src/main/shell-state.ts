import type { Problem, Screen, ShellState, TabView } from '../shared/shell.ts';
import type { SystemCheck } from './check-system.ts';
import type { Phase } from './tab.ts';
import type { System } from './systems.ts';

/** A system that a link offers and the person has not agreed to yet. */
export interface Offer {
  origin: string;
  name: string;
  /** What was found after the person agreed. */
  check?: SystemCheck | 'checking';
}

export interface ShellFacts {
  platform: string;
  systems: readonly System[];
  phases: ReadonlyMap<string, Phase>;
  unread: ReadonlyMap<string, number>;
  /** The addresses of the logos that were found. */
  logos: ReadonlyMap<string, string>;
  activeId: string | undefined;
  renamingId: string | undefined;
  offer: Offer | undefined;
}

const hostOf = (origin: string) => new URL(origin).host;

const addProblems = {
  unreachable: 'add-unreachable',
  insecure: 'add-insecure',
  'not-plexara': 'add-not-plexara',
  'too-old': 'add-too-old',
  off: 'add-off',
} as const satisfies Record<Exclude<SystemCheck, 'ready'>, Problem>;

export function describeShell(facts: ShellFacts): ShellState {
  const tabs = facts.systems.map((system): TabView => ({
    id: system.id,
    name: system.name,
    logo: facts.logos.get(system.id) ?? 'mark.svg',
    isActive: facts.offer === undefined && system.id === facts.activeId,
    isRenaming: system.id === facts.renamingId,
    unread: facts.unread.get(system.id) ?? 0,
  }));
  const count = tabs.length + (facts.offer === undefined ? 0 : 1);
  const bar = count > 1 ? 'tabs' : 'title';
  return { platform: facts.platform, bar, tabs, screen: describeScreen(facts, tabs) };
}

function describeScreen(facts: ShellFacts, tabs: readonly TabView[]): Screen {
  if (facts.offer !== undefined) return describeOffer(facts.offer);
  const system = facts.systems.find((candidate) => candidate.id === facts.activeId);
  const tab = tabs.find((candidate) => candidate.isActive);
  if (system === undefined || tab === undefined) return { kind: 'first-start' };
  const host = hostOf(system.origin);
  const phase = facts.phases.get(system.id) ?? { kind: 'loading' };
  return phase.kind === 'problem'
    ? { kind: 'problem', problem: phase.problem, name: system.name, host }
    : { kind: phase.kind, tab, host };
}

function describeOffer({ origin, name, check }: Offer): Screen {
  const host = hostOf(origin);
  if (check === undefined || check === 'checking' || check === 'ready') {
    return { kind: 'confirm', host, name, isChecking: check !== undefined };
  }
  return { kind: 'problem', problem: addProblems[check], name, host };
}
