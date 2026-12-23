import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { canCopyAll } from '../../src/lib/workbench.svelte.js';
import { setup, openFile, calls } from './helpers.js';

let board;
beforeEach(() => {
  board = 'before';
  vi.stubGlobal('navigator', { clipboard: { writeText: async (text) => { board = text; } } });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('copy all text', () => {
  it('copies the source with unsaved edits, from the tab or from the menu of the file', async () => {
    const { platform, workbench } = await setup();
    const tab = await openFile(workbench, '/docs/a.md');
    await workbench.copyAll();
    expect(board).toBe('alpha\n');
    tab.doc.edited('**new**');
    await workbench.copyFile('/docs/a.md');
    expect(board).toBe('**new**');
    expect(calls(platform, 'read_text')).toHaveLength(0);
  });

  it('shows for a moment that it worked, counted from the last copy', async () => {
    const { workbench } = await setup();
    const tab = await openFile(workbench, '/docs/a.md');
    vi.useFakeTimers();
    await workbench.copyAll(tab);
    vi.advanceTimersByTime(1000);
    await workbench.copyAll(tab);
    vi.advanceTimersByTime(1000);
    expect(tab.copied).toBe(true);
    vi.advanceTimersByTime(500);
    expect(tab.copied).toBe(false);
  });

  it('copies a file that is not open, and reports one that cannot be copied', async () => {
    const { workbench } = await setup({ files: { '/docs/b.md': 'beta\n', '/docs/big.txt': 'a'.repeat(5_000_001) } });
    await workbench.copyFile('/docs/b.md');
    expect(board).toBe('beta\n');
    await expect(workbench.copyFile('/docs/big.txt')).rejects.toThrow('big.txt');
    await expect(workbench.copyFile('/docs/gone.txt')).rejects.toMatchObject({ code: 'not-found' });
    expect(board).toBe('beta\n');
  });

  it('nothing to copy leaves the clipboard alone', async () => {
    const { workbench } = await setup({ files: { '/docs/empty.txt': '', '/docs/a.pdf': '%PDF-1.4' } });
    await workbench.copyFile('/docs/empty.txt');
    await openFile(workbench, '/docs/empty.txt');
    await workbench.copyAll();
    const picture = await openFile(workbench, '/docs/a.pdf');
    expect(canCopyAll(picture.doc)).toBe(false);
    await workbench.copyAll();
    workbench.newTab();
    expect(canCopyAll(workbench.doc)).toBe(false);
    await workbench.copyAll();
    expect(board).toBe('before');
  });
});
