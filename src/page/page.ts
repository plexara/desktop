import type { Problem, Screen, ShellBridge, ShellState, TabView } from '../shared/shell.ts';

declare global {
  interface Window {
    shell: ShellBridge;
  }
}

const { shell } = window;
const strip = find('strip');
const main = find('screen');
/** The mark of Plexara, for what has no logo of its own. */
const mark = 'mark.svg';
let shown: ShellState | undefined;

shell.onState((state) => {
  const before = shown;
  shown = state;
  document.body.dataset['platform'] = state.platform;
  document.body.dataset['bar'] = state.bar;
  // The same screen is left alone, so that what the person types in it stays.
  if (JSON.stringify(before?.screen) !== JSON.stringify(state.screen)) drawScreen(state.screen);
  drawTabs(state); // after the screen, because the field for a new name takes the keyboard
});
new ResizeObserver(() => {
  if (shown?.bar === 'tabs') hideTabsThatDoNotFit(shown.tabs);
}).observe(strip);

function drawTabs({ bar, tabs, screen }: ShellState): void {
  if (strip.querySelector('input') !== null && tabs.some((tab) => tab.isRenaming)) return;
  const [only] = tabs;
  if (bar === 'title') {
    strip.replaceChildren(...(only === undefined ? drawAppName() : [drawTitle(only)]));
    selectField();
    return;
  }
  const entries = tabs.map((tab, place) => drawTab(tab, place));
  if (screen.kind === 'confirm' || (screen.kind === 'problem' && isAboutAdding(screen.problem))) {
    entries.push(
      element('div', { className: 'tab active' }, [
        drawLogo(mark),
        element('span', { className: 'name', textContent: 'New system' }),
      ]),
    );
  }
  strip.replaceChildren(...entries);
  hideTabsThatDoNotFit(tabs);
  selectField();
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
  if (tab.isRenaming) return drawRenaming(tab, 'title');
  const button = element('button', { type: 'button', className: 'title' }, [
    drawLogo(tab.logo),
    element('span', { className: 'name', textContent: tab.name }),
  ]);
  button.ariaHasPopup = 'menu';
  for (const event of ['click', 'contextmenu']) {
    button.addEventListener(event, () => {
      shell.act({ do: 'tab-menu', id: tab.id });
    });
  }
  return button;
}

function drawTab(tab: TabView, place: number): HTMLElement {
  if (tab.isRenaming) return drawRenaming(tab);
  const button = element('button', { type: 'button', className: 'tab', title: tab.name }, [
    drawLogo(tab.logo),
    element('span', { className: 'name', textContent: tab.name }),
  ]);
  button.dataset['id'] = tab.id;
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

function drawRenaming(tab: TabView, className = 'tab active'): HTMLElement {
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
  return element('div', { className }, [drawLogo(tab.logo), field]);
}

/** A name stands beside every logo, so it needs no text of its own. */
function drawLogo(address: string, className = 'logo'): HTMLElement {
  const image = element('img', { className, src: address, alt: '', draggable: false });
  image.addEventListener('error', () => (image.src = mark), { once: true });
  return image;
}

/** Puts the tabs that do not fit in a menu. The active one always stays in sight. */
function hideTabsThatDoNotFit(tabs: readonly TabView[]): void {
  strip.querySelector('.more')?.remove();
  const buttons = [...strip.querySelectorAll<HTMLElement>('.tab')];
  for (const button of buttons) button.hidden = false;
  if (strip.scrollWidth <= strip.clientWidth) return;
  const more = element('button', { type: 'button', className: 'more', textContent: '00 more' });
  strip.append(more);
  const hidden: string[] = [];
  for (const button of buttons.toReversed()) {
    if (strip.scrollWidth <= strip.clientWidth) break;
    const { id } = button.dataset;
    if (id === undefined || button.classList.contains('active')) continue;
    button.hidden = true;
    hidden.unshift(id);
  }
  more.textContent = `${String(hidden.length)} more`;
  more.title = tabs
    .filter((tab) => hidden.includes(tab.id))
    .map((tab) => tab.name)
    .join(', ');
  more.addEventListener('click', () => {
    shell.act({ do: 'more', ids: hidden });
  });
}

function drawScreen(screen: Screen): void {
  main.replaceChildren(...describe(screen));
  // A name that is being typed ends when its field loses the keyboard.
  if (strip.querySelector('input') === null) {
    main.querySelector<HTMLElement>('[autofocus]')?.focus();
  }
}

function describe(screen: Screen): HTMLElement[] {
  switch (screen.kind) {
    case 'first-start':
      return [
        drawLogo(mark, 'logo large'),
        element('h1', { textContent: 'Add your first system' }),
        paragraph(
          'lead',
          'Open the setup page your organization sent you, and press ',
          strong('Set up the app'),
          '. The system appears here as a tab.',
        ),
        element('div', { className: 'example' }, [
          element('span', { textContent: 'The setup page has an address like this' }),
          element('code', { textContent: 'https://data.example.com/portal/desktop' }),
        ]),
        paragraph(
          'quiet',
          'No setup page? Ask the person who looks after Plexara in your organization.',
        ),
      ];
    case 'confirm':
      return [drawConfirmation(screen.host, screen.name, screen.isChecking)];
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

function drawConfirmation(host: string, name: string, isChecking: boolean): HTMLElement {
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
      'Check that this is your organization’s address. Anybody can send you a link like this one.',
    ),
    element('label', { htmlFor: 'name', textContent: 'Name of the tab' }),
    field,
    paragraph('hint', 'Suggested by the link. You can change it now or later.'),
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
      `${host} answered, but not as Plexara. Check the link with the person who sent it.`,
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
