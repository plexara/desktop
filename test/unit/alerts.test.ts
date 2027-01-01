import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { Alerts } from '../../src/main/alerts.ts';
import { Notification, resetElectron } from './electron.ts';

vi.mock('electron', () => import('./electron.ts'));

beforeEach(() => {
  resetElectron();
  vi.useFakeTimers();
});

const alert = { id: '1', title: 'Ana', body: 'Hello', path: '/portal/inbox' };

function createAlerts(platform: NodeJS.Platform = 'darwin') {
  vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  let name = 'ACME';
  const open = vi.fn();
  const alerts = new Alerts({ group: 'a', name: () => name, open });
  return { alerts, open, rename: (to: string) => (name = to) };
}

const texts = () => Notification.all.map((it) => it.options['body']);
/** The place in the order of those that are still there. */
const left = () =>
  Notification.all.flatMap((it, place) => (it.close.mock.calls.length === 0 ? [place] : []));

describe('Alerts', () => {
  it('names the system, in the place where the page has no say', () => {
    const { alerts, rename } = createAlerts();
    alerts.show(alert);
    expect(Notification.all[0]?.options).toEqual({
      groupId: 'a',
      title: 'ACME',
      subtitle: 'Ana',
      body: 'Hello',
    });
    expect(Notification.all[0]?.show).toHaveBeenCalledOnce();
    rename('Our data');
    alerts.show({ ...alert, id: '2' });
    expect(Notification.all[1]?.options['title']).toBe('Our data');
  });

  it.each([
    ['win32', 'Ana <b>&\nHello <a href="https://example.com">'],
    ['linux', 'Ana &lt;b&gt;&amp;\nHello &lt;a href="https://example.com"&gt;'],
  ] as const)('has no place for a subtitle on %s, and no markup', (platform, body) => {
    const { alerts } = createAlerts(platform);
    const hostile = { title: 'Ana <b>&', body: 'Hello <a href="https://example.com">' };
    alerts.show({ ...alert, ...hostile });
    alerts.show({ ...alert, id: '2', body: '' });
    expect(Notification.all[0]?.options).toEqual({ groupId: 'a', title: 'ACME', body });
    expect(texts()[1]).toBe('Ana');
  });

  it('opens the path of the one that was clicked', () => {
    const { alerts, open } = createAlerts();
    alerts.show(alert);
    alerts.show({ ...alert, id: '2', path: '/portal/b' });
    Notification.all[0]?.emit('click');
    expect(open).toHaveBeenCalledExactlyOnceWith('/portal/inbox');
  });

  it('shows the same one once, and a changed one in its place', () => {
    const { alerts } = createAlerts();
    alerts.show(alert);
    alerts.show({ ...alert });
    expect(Notification.all).toHaveLength(1);
    alerts.show({ ...alert, body: 'Hello again' });
    expect(texts()).toEqual(['Hello', 'Hello again']);
    expect(left()).toEqual([1]);
    alerts.show({ ...alert, body: 'Hello again' });
    expect(Notification.all).toHaveLength(2);
  });

  it('shows ten in a minute', () => {
    const { alerts } = createAlerts();
    const show = (id: number) => {
      alerts.show({ ...alert, id: String(id) });
      return Notification.all.length;
    };
    for (let id = 1; id <= 10; id += 1) {
      expect(show(id)).toBe(id);
      vi.advanceTimersByTime(1000);
    }
    expect(show(11)).toBe(10);
    vi.advanceTimersByTime(49_999); // the first is a minute old in a moment
    expect(show(11)).toBe(10);
    vi.advanceTimersByTime(1);
    vi.setSystemTime(0); // the clock of the computer has no part in it
    expect(show(11)).toBe(11);
    expect(show(12)).toBe(11);
    alerts.show({ ...alert, body: 'changed' }); // nor does a changed one get around it
    expect(Notification.all).toHaveLength(11);
    expect(left()).toHaveLength(11);
  });

  it('forgets the oldest of many', () => {
    const { alerts } = createAlerts();
    for (let id = 0; id < 101; id += 1) {
      alerts.show({ ...alert, id: String(id) });
      vi.advanceTimersByTime(6000);
    }
    expect(Notification.all).toHaveLength(101);
    expect(left()[0]).toBe(1);
    expect(left()).toHaveLength(100);
  });

  it('takes them all away', () => {
    const { alerts } = createAlerts();
    alerts.show(alert);
    alerts.show({ ...alert, id: '2' });
    alerts.clear();
    expect(left()).toEqual([]);
    alerts.clear();
    expect(Notification.all[0]?.close).toHaveBeenCalledOnce();
    alerts.show(alert); // a new sign-in begins anew
    expect(Notification.all).toHaveLength(3);
  });

  it('shows nothing where the computer has no notifications', () => {
    const { alerts } = createAlerts();
    Notification.isSupported.mockReturnValueOnce(false);
    alerts.show(alert);
    expect(Notification.all).toEqual([]);
    alerts.show(alert);
    expect(Notification.all).toHaveLength(1);
  });
});
