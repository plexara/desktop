import type { WebContents } from 'electron';

/** How a page answered when it was told to end. One that hangs is ended without its answer. */
export type Leaving = 'left' | 'stays' | 'hung';

const patience = 5000;

/** Ends a page at once, whatever it does. */
export function killPage(contents: WebContents): void {
  if (contents.isDestroyed()) return;
  contents.forcefullyCrashRenderer(); // or a page that hangs goes on
  contents.close();
}

/**
 * Ends a page without asking it. It waits a moment first, because the page may be the one whose
 * event is being answered, and Electron does not allow it to end then.
 */
export async function endPage(contents: WebContents): Promise<void> {
  if (contents.isDestroyed()) return;
  await new Promise<void>((resolve) => {
    contents.once('destroyed', () => {
      resolve();
    });
    setImmediate(() => {
      killPage(contents);
    });
  });
}

/** Ends a page as a browser does, which lets it ask first. */
export function leavePage(contents: WebContents, wait = patience): Promise<Leaving> {
  if (contents.isDestroyed()) return Promise.resolve('left');
  return new Promise((resolve) => {
    const end = (leaving: Leaving) => {
      clearTimeout(timer);
      resolve(leaving);
    };
    const timer = setTimeout(() => {
      end('hung');
      killPage(contents);
    }, wait);
    contents.once('destroyed', () => {
      end('left');
    });
    contents.once('will-prevent-unload', (event) => {
      if (event.defaultPrevented) return;
      end('stays'); // the person chose it
    });
    contents.close({ waitForBeforeUnload: true });
  });
}
