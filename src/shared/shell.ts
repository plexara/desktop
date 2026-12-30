/** What the app's own page shows, and what it can ask for. Both sides import this file. */

export const stripHeight = 48;

export interface TabView {
  id: string;
  name: string;
  letter: string;
  /** One of six colors, so that systems with the same letter look different. */
  color: number;
  isActive: boolean;
  isRenaming: boolean;
}

export type Problem =
  | 'unreachable'
  | 'insecure'
  | 'crashed'
  | 'sign-in-failed'
  | 'add-unreachable'
  | 'add-insecure'
  | 'add-not-plexara'
  | 'add-too-old'
  | 'add-off';

export type Screen =
  | { kind: 'first-start' }
  | { kind: 'confirm'; host: string; name: string; isChecking: boolean }
  | { kind: 'signed-out' | 'waiting' | 'loading' | 'open'; tab: TabView; host: string }
  | { kind: 'problem'; problem: Problem; name: string; host: string };

export interface ShellState {
  platform: string;
  tabs: TabView[];
  screen: Screen;
}

export type Action =
  | { do: 'select' | 'tab-menu'; id: string }
  | { do: 'more'; ids: string[] }
  | { do: 'rename'; id: string; name: string }
  | { do: 'move'; id: string; place: number }
  | { do: 'add'; name: string }
  | { do: 'cancel' | 'retry' | 'sign-in' };

export interface ShellBridge {
  onState(show: (state: ShellState) => void): void;
  act(action: Action): void;
}
