import type { WebContents } from 'electron';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { endPage, killPage, leavePage } from '../../src/main/page-end.ts';
import { FakeContents } from './electron.ts';

vi.mock('electron', () => import('./electron.ts'));
beforeEach(() => {
  vi.useFakeTimers();
});

function createPage() {
  const page = new FakeContents();
  return { page, contents: page as unknown as WebContents };
}

describe('endPage', () => {
  it('ends a page after the event that is being answered, without a question', async () => {
    const { page, contents } = createPage();
    page.isUnsaved = true;
    const ending = endPage(contents);
    expect(page.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    await ending;
    expect(page.close).toHaveBeenCalledExactlyOnceWith();
    expect(page.forcefullyCrashRenderer).toHaveBeenCalledOnce();
    await endPage(contents); // Electron throws when an ended page is told to end
    await vi.advanceTimersByTimeAsync(0);
    expect(page.close).toHaveBeenCalledOnce();
  });

  it('leaves a page that ended by itself in that moment', async () => {
    const { page, contents } = createPage();
    const ending = endPage(contents);
    page.close();
    await ending;
    await vi.advanceTimersByTimeAsync(0);
    expect(page.close).toHaveBeenCalledOnce();
  });
});

describe('killPage', () => {
  function killOn(platform: string, id: number, kill = vi.fn()) {
    vi.stubGlobal(
      'process',
      Object.create(process, { platform: { value: platform }, kill: { value: kill } }),
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const { page, contents } = createPage();
    page.getOSProcessId.mockReturnValue(id);
    killPage(contents);
    expect(page.isDestroyed()).toBe(true);
    return { crash: page.forcefullyCrashRenderer, kill };
  }

  it.each(['darwin', 'linux'])('leaves no copy of the memory of a page on %s', (platform) => {
    const { crash, kill } = killOn(platform, 4711);
    expect(kill).toHaveBeenCalledExactlyOnceWith(4711, 'SIGKILL');
    expect(crash).not.toHaveBeenCalled();
  });

  it.each([
    ['win32', 4711],
    ['linux', 0],
    ['darwin', -1],
  ])('sends no signal on %s to %i', (platform, id) => {
    const { crash, kill } = killOn(platform, id);
    expect(kill).not.toHaveBeenCalled();
    expect(crash).toHaveBeenCalledOnce();
  });

  it.each([
    ['ended by itself', 'ESRCH', 0],
    ['takes no signal', 'EPERM', 1],
  ])('closes a page whose process %s', (_name, code, crashes) => {
    const kill = vi.fn(() => {
      throw Object.assign(new Error(code), { code });
    });
    const { crash } = killOn('linux', 4711, kill);
    expect(kill).toHaveBeenCalledOnce();
    expect(crash).toHaveBeenCalledTimes(crashes);
  });
});

describe('leavePage', () => {
  it('lets a page ask, and says whether it ended', async () => {
    const { page, contents } = createPage();
    page.isUnsaved = true;
    expect(await leavePage(contents)).toBe('stays');
    page.isUnsaved = false;
    expect(await leavePage(contents)).toBe('left');
    expect(page.close).toHaveBeenLastCalledWith({ waitForBeforeUnload: true });
    expect(vi.getTimerCount()).toBe(0);
    expect(await leavePage(contents)).toBe('left');
    expect(page.close).toHaveBeenCalledTimes(2);
  });

  it('gives a page its time again after a person who thought for long', async () => {
    const { page, contents } = createPage();
    page.close.mockReturnValueOnce(undefined);
    const answer = vi.fn();
    void leavePage(contents).then(answer);
    await vi.advanceTimersByTimeAsync(4999);
    page.emit('will-prevent-unload', { defaultPrevented: true }); // the person chose to leave
    await vi.advanceTimersByTimeAsync(4999);
    expect(answer).not.toHaveBeenCalled();
    page.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(answer).toHaveBeenCalledExactlyOnceWith('left');
    expect(page.forcefullyCrashRenderer).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not wait for a page that hangs', async () => {
    const { page, contents } = createPage();
    page.close.mockReturnValueOnce(undefined);
    const answer = vi.fn();
    void leavePage(contents).then(answer);
    await vi.advanceTimersByTimeAsync(4999);
    expect(answer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toHaveBeenCalledExactlyOnceWith('hung');
    expect(page.forcefullyCrashRenderer).toHaveBeenCalledOnce(); // or it goes on without a window
    expect(page.isDestroyed()).toBe(true);
  });
});
