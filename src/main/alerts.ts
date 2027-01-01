import { Notification } from 'electron';

import type { PortalAlert } from '../shared/portal.ts';

export interface AlertsOptions {
  /** Groups the notifications of one system. No page and no person sees it. */
  group: string;
  /** The name of the system, as it is on its tab now. */
  name: () => string;
  /** The person clicked a notification. */
  open: (path: string) => void;
}

const maxPerMinute = 10;
/** How many are remembered, so that the same one does not come twice. */
const maxKept = 100;

/** The notifications of one system. */
export class Alerts {
  readonly #options: AlertsOptions;
  /**
   * By the id that the page gave, the oldest first. A notification that nothing refers to is
   * collected, and then a click on it does nothing.
   */
  readonly #kept = new Map<string, { text: string; notification: Notification }>();
  /** When the ones of the last minute were shown. */
  #times: number[] = [];

  constructor(options: AlertsOptions) {
    this.#options = options;
  }

  /** Shows an alert once. One with the same id and another text takes its place. */
  show(alert: PortalAlert): void {
    const text = JSON.stringify(alert);
    const before = this.#kept.get(alert.id);
    if (before?.text === text || !Notification.isSupported() || this.#isTooMany()) return;
    this.#drop(alert.id);
    const notification = new Notification({
      groupId: this.#options.group,
      ...describeAlert(this.#options.name(), alert),
    });
    notification.on('click', () => {
      this.#options.open(alert.path);
    });
    this.#kept.set(alert.id, { text, notification });
    const [oldest] = this.#kept.keys();
    if (oldest !== undefined && this.#kept.size > maxKept) this.#drop(oldest);
    notification.show();
  }

  /** Takes them all away, also from the list that the operating system keeps. */
  clear(): void {
    for (const id of [...this.#kept.keys()]) this.#drop(id);
  }

  #drop(id: string): void {
    const kept = this.#kept.get(id);
    this.#kept.delete(id);
    kept?.notification.close();
  }

  #isTooMany(): boolean {
    const now = performance.now(); // a clock that is set back does not stop it
    this.#times = this.#times.filter((time) => now - time < 60_000);
    if (this.#times.length >= maxPerMinute) return true;
    this.#times.push(now);
    return false;
  }
}

/** The name of the system comes first, where the page has no say. */
function describeAlert(name: string, { title, body }: PortalAlert) {
  if (process.platform === 'darwin') return { title: name, subtitle: title, body };
  const text = body === '' ? title : `${title}\n${body}`;
  return { title: name, body: process.platform === 'linux' ? escapeMarkup(text) : text };
}

/** Linux desktops read markup there, with links and images. */
function escapeMarkup(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
