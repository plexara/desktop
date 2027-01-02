import { sayCount } from '../shared/shell.ts';
import type {
  Bar,
  Problem,
  Screen,
  ShellBridge,
  ShellState,
  TabView,
  Typed,
} from '../shared/shell.ts';

declare global {
  interface Window {
    shell: ShellBridge;
  }
}

const { shell } = window;
const strip = find('strip');
const main = find('screen');
const moves = find('moves');
/** The mark of Plexara, for what has no logo of its own. */
const mark = 'mark.svg';
let shown: ShellState | undefined;
/** New tabs in the place of the old ones would end it. */
let isDragging = false;
/** Nor would a click count that began on a button which is not there any more when it ends. */
let isPressed = false;
/** What the bar shows, without the counts. */
let drawn = '';

shell.onState((state) => {
  const before = shown;
  shown = state;
  document.body.dataset['platform'] = state.platform;
  document.body.dataset['bar'] = state.bar;
  // The same screen is left alone, so that what the person types in it stays.
  const isNew = JSON.stringify(before?.screen) !== JSON.stringify(state.screen);
  if (isNew) main.replaceChildren(...describe(state.screen));
  drawTabs(state);
  showMoves(state);
  // A name that is being typed ends when its field loses the keyboard.
  if (isNew && strip.querySelector('input') === null) focusScreen();
});
for (const move of ['back', 'forward'] as const) {
  find(move).addEventListener('click', () => {
    shell.act({ do: move });
  });
}
strip.addEventListener('pointerdown', ({ button, ctrlKey }) => {
  isPressed = button === 0 && !ctrlKey; // the others open a menu, and the page does not hear the end
});
for (const end of ['pointerup', 'pointercancel', 'contextmenu', 'blur']) {
  window.addEventListener(end, () => {
    if (!isPressed) return;
    // The click comes after this event.
    setTimeout(() => {
      isPressed = false;
      if (shown !== undefined) drawTabs(shown);
    });
  });
}
new ResizeObserver(() => {
  if (shown?.bar === 'tabs') hideTabsThatDoNotFit(shown.tabs);
}).observe(strip);

/** They keep their place while there is nowhere to go, so that the tabs do not move. */
function showMoves({ platform, tabs, moves: possible }: ShellState): void {
  moves.hidden = tabs.length === 0;
  const keys = platform === 'darwin' ? ['⌘[', '⌘]'] : ['Alt+←', 'Alt+→'];
  for (const [place, move] of (['back', 'forward'] as const).entries()) {
    const name = move === 'back' ? 'Back' : 'Forward';
    Object.assign(find(move), {
      disabled: !possible.includes(move),
      ariaLabel: name,
      title: `${name} (${keys[place] ?? ''})`,
    });
  }
}

function drawTabs(state: ShellState): void {
  const { bar, tabs, screen } = state;
  if (strip.querySelector('input') !== null && tabs.some((tab) => tab.isRenaming)) return;
  if (isDragging) return;
  const drawing = JSON.stringify([
    bar,
    isAdding(screen),
    screen.kind === 'address',
    tabs.map((tab) => ({ ...tab, unread: 0 })),
  ]);
  if (drawing === drawn) showCounts(bar, tabs);
  else if (!isPressed) {
    drawn = drawing;
    drawBar(state);
  }
}

function drawBar(state: ShellState): void {
  const { bar, tabs } = state;
  const focused = strip.contains(document.activeElement) ? document.activeElement : null;
  const id = focused instanceof HTMLElement ? focused.dataset['id'] : undefined;
  strip.querySelector('input')?.blur(); // keeps the name that is being typed
  const [only] = tabs;
  if (bar === 'title') {
    strip.replaceChildren(...(only === undefined ? drawAppName() : [drawTitle(only)]));
  } else {
    strip.replaceChildren(...drawEntries(state));
    hideTabsThatDoNotFit(tabs);
  }
  if (id !== undefined) strip.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.focus();
  selectField();
}

function drawEntries({ tabs, screen, platform }: ShellState): HTMLElement[] {
  const entries = tabs.map((tab, place) => drawTab(tab, place, platform === 'darwin'));
  if (isAdding(screen)) {
    entries.push(
      element('div', { className: 'tab active' }, [
        element('span', { className: 'name', textContent: 'New system' }),
      ]),
    );
  }
  entries.push(drawPlus(screen.kind === 'address'));
  return entries;
}

function drawPlus(isActive: boolean): HTMLElement {
  const name = 'Add a system';
  const plus = element('button', {
    type: 'button',
    className: 'plus',
    title: name,
    ariaLabel: name,
  });
  plus.dataset['id'] = 'plus'; // keeps the keyboard when the bar is drawn again
  plus.classList.toggle('active', isActive);
  plus.addEventListener('click', () => {
    shell.act({ do: 'start-adding' });
    focusScreen(); // when it is there already
  });
  return plus;
}

function isAdding(screen: Screen): boolean {
  return screen.kind === 'confirm' || (screen.kind === 'problem' && isAboutAdding(screen.problem));
}

function showCounts(bar: Bar, tabs: readonly TabView[]): void {
  for (const tab of tabs) {
    const button = strip.querySelector<HTMLElement>(`[data-id="${CSS.escape(tab.id)}"]`);
    if (button !== null) label(button, tab); // a name that is being changed has no count
  }
  if (bar === 'tabs') hideTabsThatDoNotFit(tabs);
}

/** The field for a new name takes the keyboard. */
function selectField(): void {
  const field = strip.querySelector('input');
  field?.focus();
  field?.select();
}

function drawAppName(): HTMLElement[] {
  return [drawLogo(mark), element('span', { className: 'name', textContent: 'Plexara Desktop' })];
}

/** The name of the only system. A click opens the menu that a tab has. */
function drawTitle(tab: TabView): HTMLElement {
  if (tab.isRenaming) return drawRenaming(tab, 'title', [drawLogo(tab.logo)]);
  const button = drawButton('title', tab.id, drawLogo(tab.logo));
  label(button, tab);
  button.ariaHasPopup = 'menu';
  for (const event of ['click', 'contextmenu']) {
    button.addEventListener(event, () => {
      shell.act({ do: 'tab-menu', id: tab.id });
    });
  }
  return button;
}

function drawTab(tab: TabView, place: number, isMac: boolean): HTMLElement {
  const keys = drawKeys(place, isMac);
  if (tab.isRenaming) return drawRenaming(tab, 'tab active', keys);
  const button = drawButton('tab', tab.id, ...keys);
  label(button, tab);
  if (keys.length > 0) {
    button.ariaKeyShortcuts = `${isMac ? 'Meta' : 'Control'}+${String(place + 1)}`;
  }
  button.classList.toggle('active', tab.isActive);
  if (tab.isActive) button.setAttribute('aria-current', 'page');
  button.addEventListener('click', () => {
    shell.act({ do: 'select', id: tab.id });
  });
  button.addEventListener('contextmenu', () => {
    shell.act({ do: 'tab-menu', id: tab.id });
  });
  button.draggable = true;
  button.addEventListener('dragstart', (event) => {
    event.dataTransfer?.setData('text/x-tab', tab.id);
    isDragging = true;
  });
  button.addEventListener('dragend', () => {
    isDragging = false;
    if (shown !== undefined) drawTabs(shown);
  });
  button.addEventListener('dragover', (event) => {
    if (event.dataTransfer?.types.includes('text/x-tab') === true) event.preventDefault();
  });
  button.addEventListener('drop', (event) => {
    event.preventDefault();
    const id = event.dataTransfer?.getData('text/x-tab') ?? '';
    if (id !== '') shell.act({ do: 'move', id, place });
  });
  return button;
}

/** The keys that open the tab. The menu has them for the first nine. */
function drawKeys(place: number, isMac: boolean): HTMLElement[] {
  if (place >= 9) return [];
  const textContent = `${isMac ? '⌘' : 'Ctrl+'}${String(place + 1)}`;
  return [element('span', { className: 'keys', textContent })];
}

function drawRenaming(tab: TabView, className: string, before: HTMLElement[]): HTMLElement {
  const field = element('input', { value: tab.name, maxLength: 60, ariaLabel: 'Name of the tab' });
  let isDone = false;
  const finish = (name: string) => {
    if (isDone) return;
    isDone = true;
    field.remove();
    shell.act({ do: 'rename', id: tab.id, name });
  };
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') finish(field.value);
    if (event.key === 'Escape') finish(tab.name);
  });
  field.addEventListener('blur', () => {
    finish(field.value);
  });
  return element('div', { className }, [...before, field]);
}

function describeTab({ name, unread }: Pick<TabView, 'name' | 'unread'>): string {
  return unread === 0 ? name : `${name}, ${String(unread)} unread`;
}

/** A button of the bar. The id is what gives it the keyboard back when the bar is drawn again. */
function drawButton(className: string, id: string, ...before: HTMLElement[]): HTMLElement {
  const button = element('button', { type: 'button', className }, [
    ...before,
    element('span', { className: 'name' }),
    element('span', { className: 'count' }),
  ]);
  button.dataset['id'] = id;
  return button;
}

/** Writes the name and the count on a button of the bar, which stays the same one. */
function label(button: HTMLElement, { name, unread }: Pick<TabView, 'name' | 'unread'>): void {
  const [text, count] = button.querySelectorAll<HTMLElement>('.name, .count');
  if (text === undefined || count === undefined) return;
  text.textContent = name;
  count.textContent = unread === 0 ? '' : sayCount(unread);
  count.hidden = unread === 0;
  button.title = describeTab({ name, unread });
  button.ariaLabel = button.title;
}

/** A name stands beside every logo, so it needs no text of its own. */
function drawLogo(address: string, className = 'logo'): HTMLElement {
  const image = element('img', { className, src: address, alt: '', draggable: false });
  image.addEventListener('error', () => (image.src = mark), { once: true });
  return image;
}

/** Puts the tabs that do not fit in a menu. The active one always stays in sight. */
function hideTabsThatDoNotFit(tabs: readonly TabView[]): void {
  const more = strip.querySelector<HTMLElement>('.more') ?? strip.appendChild(drawMore());
  const buttons = [...strip.querySelectorAll<HTMLElement>('.tab')];
  for (const button of buttons) button.hidden = false;
  more.classList.add('aside'); // and not hidden, which would take the keyboard from it
  more.hidden = strip.scrollWidth <= strip.clientWidth;
  more.classList.remove('aside');
  if (more.hidden) return;
  // The widest it can become, so that the tabs still fit when it is known.
  label(more, { name: '00 more', unread: tabs.some((tab) => tab.unread > 0) ? 100 : 0 });
  for (const button of buttons.toReversed()) {
    if (strip.scrollWidth <= strip.clientWidth) break;
    const isKept = button.dataset['id'] === undefined || button.classList.contains('active');
    button.hidden = !isKept;
  }
  const hidden = findHidden();
  const hiddenTabs = tabs.filter((tab) => hidden.includes(tab.id));
  const unread = hiddenTabs.reduce((sum, tab) => sum + tab.unread, 0);
  label(more, { name: `${String(hidden.length)} more`, unread });
  more.title = hiddenTabs.map(describeTab).join('; ');
}

function drawMore(): HTMLElement {
  const more = drawButton('more', 'more');
  more.addEventListener('click', () => {
    shell.act({ do: 'more', ids: findHidden() });
  });
  return more;
}

function findHidden(): string[] {
  const hidden = strip.querySelectorAll<HTMLElement>('.tab[hidden]');
  return [...hidden].map((tab) => tab.dataset['id'] ?? '');
}

function focusScreen(): void {
  main.querySelector<HTMLElement>('[autofocus]')?.focus();
}

function describe(screen: Screen): HTMLElement[] {
  switch (screen.kind) {
    case 'first-start':
      return [
        element('h1', { textContent: 'Add your first system' }),
        paragraph(
          'lead',
          'Enter the address of your organization’s Plexara, or press ',
          strong('Set up the app'),
          ' on the setup page it sent you.',
        ),
        drawAddress(screen),
        paragraph(
          'quiet last',
          'No address? Ask the person who looks after Plexara in your organization.',
        ),
      ];
    case 'address':
      return [
        element('h1', { textContent: 'Add a system' }),
        paragraph('lead', 'Enter the address of the Plexara you want to add.'),
        drawAddress(screen, button('Cancel', 'cancel')),
      ];
    case 'confirm':
      return [drawConfirmation(screen)];
    case 'signed-out':
      return [
        drawLogo(screen.tab.logo, 'logo large'),
        element('h1', { textContent: `Sign in to ${screen.tab.name}` }),
        paragraph('quiet host', screen.host),
        paragraph(
          '',
          'You sign in with your browser, so your passwords and passkeys work as they always do. Then you come back here.',
        ),
        buttons(button('Sign in', 'sign-in', true)),
      ];
    case 'waiting':
      return [
        drawLogo(screen.tab.logo, 'logo large'),
        element('h1', { textContent: 'Finish in your browser' }),
        paragraph(
          '',
          `Sign in to ${screen.tab.name} there and press `,
          strong('Continue'),
          '. This tab opens by itself.',
        ),
        paragraph('quiet', 'Closed the browser page?'),
        buttons(button('Open it again', 'sign-in'), button('Cancel', 'cancel')),
      ];
    case 'loading':
      return [paragraph('quiet', `Opening ${screen.tab.name}…`)];
    case 'open':
      return []; // the page of the system lies over this one
    case 'problem':
      return describeProblem(screen.problem, screen.name, screen.host);
  }
}

function drawAddress({ address, isWrong }: Typed, ...others: HTMLElement[]): HTMLElement {
  const field = element('input', {
    id: 'address',
    value: address,
    placeholder: 'data.example.com',
    spellcheck: false,
    autocapitalize: 'off',
    autofocus: true,
    ariaInvalid: String(isWrong),
  });
  field.setAttribute('aria-describedby', 'address-hint');
  const hint = element('p', {
    id: 'address-hint',
    className: isWrong ? 'hint wrong' : 'hint',
    textContent: isWrong
      ? 'The app cannot use this address. Copy it from the browser, where it begins with “https://”.'
      : 'Copy it from the browser where you use this Plexara. Any page of it will do.',
  });
  const go = element('button', { type: 'submit', className: 'primary', textContent: 'Continue' });
  const form = element('form', {}, [
    element('label', { htmlFor: 'address', textContent: 'Address' }),
    field,
    hint,
    buttons(go, ...others),
  ]);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    shell.act({ do: 'find', address: field.value });
  });
  return form;
}

function drawConfirmation({
  host,
  name,
  isChecking,
  isTyped,
}: Extract<Screen, { kind: 'confirm' }>): HTMLElement {
  const field = element('input', { id: 'name', value: name, maxLength: 60, disabled: isChecking });
  const add = element('button', {
    type: 'submit',
    className: 'primary',
    textContent: isChecking ? 'Checking…' : 'Add and sign in',
    disabled: isChecking,
  });
  const cancel = button('Cancel', 'cancel');
  const form = element('form', {}, [
    element('h1', { className: 'small', textContent: 'Do you want to add this system?' }),
    element('div', { className: 'address', textContent: host }),
    paragraph(
      'quiet',
      `Check that this is your organization’s address.${isTyped ? '' : ' Anybody can send you a link like this one.'}`,
    ),
    element('label', { htmlFor: 'name', textContent: 'Name of the tab' }),
    field,
    paragraph('hint', `${isTyped ? '' : 'Suggested by the link. '}You can change it now or later.`),
    buttons(add, cancel),
  ]);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    shell.act({ do: 'add', name: field.value });
  });
  return form;
}

function isAboutAdding(problem: Problem): boolean {
  return problem.startsWith('add-');
}

function describeProblem(problem: Problem, name: string, host: string): HTMLElement[] {
  const [title, text] = {
    unreachable: [
      `${name} does not answer`,
      `Check your connection, or whether you need your organization’s VPN. ${name} opens by itself when ${host} answers again.`,
    ],
    insecure: [
      `The connection to ${name} is not secure`,
      `This computer does not trust the certificate of ${host}. Tell your administrator. The app does not open it.`,
    ],
    crashed: [
      'This page stopped working',
      `${name} closed unexpectedly. What you did not save may be lost.`,
    ],
    'sign-in-failed': [
      'The sign-in did not work',
      `${host} did not accept it, or did not answer. Try again.`,
    ],
    'add-unreachable': [
      `${host} does not answer`,
      'Check your connection, or whether you need your organization’s VPN. Nothing was added.',
    ],
    'add-insecure': [
      `The connection to ${host} is not secure`,
      'This computer does not trust its certificate. Tell your administrator. Nothing was added.',
    ],
    'add-not-plexara': [
      'This is not a Plexara system',
      `${host} answered, but not as Plexara. Check the address.`,
    ],
    'add-too-old': [
      'This system is too old for the app',
      `${host} runs a version of Plexara without desktop support. Its administrator can update it.`,
    ],
    'add-off': [
      'The desktop app is turned off here',
      `The administrator of ${host} has turned it off for this system.`,
    ],
  }[problem] as [string, string];
  const actions = {
    unreachable: [button('Try again', 'retry', true)],
    insecure: [button('Try again', 'retry')],
    crashed: [button('Reload', 'retry', true)],
    'sign-in-failed': [button('Sign in', 'sign-in', true)],
    'add-unreachable': [button('Try again', 'retry', true), button('Cancel', 'cancel')],
    'add-insecure': [button('Close', 'cancel')],
    'add-not-plexara': [button('Close', 'cancel')],
    'add-too-old': [button('Close', 'cancel')],
    'add-off': [button('Close', 'cancel')],
  }[problem];
  return [element('h1', { textContent: title }), paragraph('', text), buttons(...actions)];
}

function button(label: string, action: 'cancel' | 'retry' | 'sign-in', isPrimary = false) {
  const made = element('button', {
    type: 'button',
    className: isPrimary ? 'primary' : '',
    textContent: label,
    autofocus: isPrimary,
  });
  made.addEventListener('click', () => {
    shell.act({ do: action });
  });
  return made;
}

function buttons(...children: HTMLElement[]): HTMLElement {
  return element('div', { className: 'buttons' }, children);
}

function strong(text: string): HTMLElement {
  return element('strong', { textContent: text });
}

function paragraph(className: string, ...children: (Node | string)[]): HTMLElement {
  return element('p', { className }, children);
}

/** Text goes in as text. Nothing here reads markup, because names come from outside. */
function element<Name extends keyof HTMLElementTagNameMap>(
  name: Name,
  properties: Partial<HTMLElementTagNameMap[Name]>,
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[Name] {
  const made = Object.assign(document.createElement(name), properties);
  if (children.length > 0) made.append(...children);
  return made;
}

function find(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`the page has no ${id}`);
  return found;
}
