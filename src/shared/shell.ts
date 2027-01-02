/** What the app's own page shows, and what it can ask for. Both sides import this file. */

/** With one system there is nothing to choose, so the bar has its name and no tabs. */
export type Bar = 'title' | 'tabs';

/** As in `style.css`. */
export const barHeights = { title: 32, tabs: 48 } as const satisfies Record<Bar, number>;

export interface TabView {
  id: string;
  name: string;
  /** The address of its logo in the app. */
  logo: string;
  isActive: boolean;
  isRenaming: boolean;
  unread: number;
}

/** A way through the pages that the person had open in a system. */
export type Move = 'back' | 'forward';

/** A number that is short enough for a tab. */
export function sayCount(count: number): string {
  return count > 99 ? '99+' : String(count);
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

/** An address that the person types. `isWrong` when the app cannot use what was typed. */
export interface Typed {
  address: string;
  isWrong: boolean;
}

export type Screen =
  | ({ kind: 'first-start' | 'address' } & Typed)
  | { kind: 'confirm'; host: string; name: string; isChecking: boolean; isTyped: boolean }
  | { kind: 'signed-out' | 'waiting' | 'loading' | 'open'; tab: TabView; host: string }
  | { kind: 'problem'; problem: Problem; name: string; host: string };

export interface ShellState {
  platform: string;
  bar: Bar;
  tabs: TabView[];
  /** Where the page in sight can go. */
  moves: Move[];
  screen: Screen;
}

export type Action =
  | { do: 'select' | 'tab-menu'; id: string }
  | { do: 'more'; ids: string[] }
  | { do: 'rename'; id: string; name: string }
  | { do: 'move'; id: string; place: number }
  | { do: 'add'; name: string }
  | { do: 'find'; address: string }
  | { do: 'start-adding' | 'cancel' | 'retry' | 'sign-in' | Move };

export interface ShellBridge {
  onState(show: (state: ShellState) => void): void;
  act(action: Action): void;
}
