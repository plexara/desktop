/**
 * Gives the page of a portal `window.plexaraDesktop`. The main process loads this in the pages of a
 * system under `/portal/`, and Electron in the top frame only. What the page passes on is checked
 * in the main process. Here it is only made small and rare, so that a page cannot flood the app.
 */
import { contextBridge, ipcRenderer } from 'electron';

import { alertLimits, isPortalPage, portalChannels } from '../shared/portal.ts';
import type { PlexaraDesktop, PortalAlert } from '../shared/portal.ts';

const maxPerSecond = 20;
const unreadEvery = 100;

/** Leaves enough for the main process to see that a text is too long. A character can count twice. */
function shorten(alert: PortalAlert): Record<string, string | undefined> {
  const cut = (name: keyof PortalAlert) => {
    const text: unknown = alert[name];
    return typeof text === 'string' ? text.slice(0, 2 * alertLimits[name] + 1) : undefined;
  };
  return { id: cut('id'), title: cut('title'), body: cut('body'), path: cut('path') };
}

function connect(): PlexaraDesktop {
  let open: ((path: string) => void) | undefined;
  let renewal: Promise<boolean> | undefined;
  let unread = 0;
  let isUnreadDue = false;
  let second = { until: -Infinity, count: 0 };

  const isTooMany = () => {
    const now = performance.now(); // a clock that is set back does not stop it
    if (now >= second.until) second = { until: now + 1000, count: 0 };
    second.count += 1;
    return second.count > maxPerSecond;
  };
  ipcRenderer.on(portalChannels.open, (_event, path: string) => {
    open?.(path);
  });
  return {
    version: 1,
    renewSession: () => {
      renewal ??= (ipcRenderer.invoke(portalChannels.renew) as Promise<boolean>).finally(() => {
        renewal = undefined;
      });
      return renewal;
    },
    signIn: () => {
      if (isTooMany()) return;
      ipcRenderer.send(portalChannels.signIn, navigator.userActivation.isActive);
    },
    setUnread: (count) => {
      if (typeof count !== 'number') return;
      unread = count;
      if (isUnreadDue) return;
      isUnreadDue = true;
      setTimeout(() => {
        isUnreadDue = false;
        ipcRenderer.send(portalChannels.unread, unread); // the last one, and none before it is missed
      }, unreadEvery);
    },
    notify: (alert) => {
      if (!isTooMany()) ipcRenderer.send(portalChannels.alert, shorten(alert));
    },
    onOpen: (callback) => {
      open = callback;
      if (!isTooMany()) ipcRenderer.send(portalChannels.listen);
    },
  };
}

// A page in a sandbox has the address of the portal, and another origin.
const isPortal = origin === location.origin && isPortalPage(location.pathname);
if (window === window.top && isPortal) {
  contextBridge.exposeInMainWorld('plexaraDesktop', connect());
}
