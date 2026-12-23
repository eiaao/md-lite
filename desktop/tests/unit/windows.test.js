import { describe, it, expect } from 'vitest';
import { createMemoryPlatform } from '../../src/platform/memory.js';
import { Workbench } from '../../src/lib/workbench.svelte.js';
import { setup, openFile, until, calls } from './helpers.js';

const names = (pane) => pane.tabs.map((tab) => tab.doc.path?.split('/').pop() ?? tab.doc.origin);

async function threeFiles() {
  const { platform, workbench } = await setup({ files: { '/docs/a.md': 'alpha\n', '/docs/b.md': 'beta\n', '/docs/c.md': 'gamma\n' } });
  const tabs = [];
  for (const name of ['a', 'b', 'c']) tabs.push(await openFile(workbench, `/docs/${name}.md`));
  return { platform, workbench, tabs };
}

/** A second window on the same disk and file ownership. */
async function secondWindow(platform, options = {}) {
  const other = createMemoryPlatform({ peer: platform, windowLabel: 'doc-second', ...options });
  const workbench = new Workbench(other);
  await workbench.init();
  return { platform: other, workbench };
}

describe('1.2 panes', () => {
  it('a tab moved to a side opens the second pane, and comes back when that pane loses its last tab', async () => {
    const { workbench, tabs: [a, b, c] } = await threeFiles();
    workbench.moveTab(b, { side: 'right' });
    expect(workbench.panes.map(names)).toEqual([['a.md', 'c.md'], ['b.md']]);
    expect(workbench.tab).toBe(b);
    workbench.moveTab(a, { side: 'right' });
    expect(workbench.panes.map(names)).toEqual([['c.md'], ['b.md', 'a.md']]);
    expect(workbench.panes[0].selected).toBe(c);
    workbench.moveTab(c, { side: 'right' });
    expect(workbench.panes.map(names)).toEqual([['b.md', 'a.md', 'c.md']]);
    expect(workbench.tab).toBe(c);
  });

  it('the left side goes in front, and the pane left behind stays as it was', async () => {
    const { workbench, tabs: [a, , c] } = await threeFiles();
    workbench.select(a);
    workbench.moveTab(c, { side: 'left' });
    expect(workbench.panes.map(names)).toEqual([['c.md'], ['a.md', 'b.md']]);
    expect(workbench.panes[1].selected).toBe(a);
    expect(workbench.tab).toBe(c);
  });

  it('a lone tab has nowhere to go', async () => {
    const { workbench } = await setup();
    const a = await openFile(workbench, '/docs/a.md');
    workbench.moveTab(a, { side: 'right' });
    expect(workbench.panes).toHaveLength(1);
  });

  it('tabs are put in order within a pane, and before a tab of the other', async () => {
    const { workbench, tabs: [a, b, c] } = await threeFiles();
    const [pane] = workbench.panes;
    workbench.moveTab(c, { pane, before: a });
    expect(names(pane)).toEqual(['c.md', 'a.md', 'b.md']);
    workbench.moveTab(c, { pane, before: null });
    expect(names(pane)).toEqual(['a.md', 'b.md', 'c.md']);
    workbench.moveTab(c, { pane });
    expect(names(pane)).toEqual(['a.md', 'b.md', 'c.md']);
    workbench.moveTab(a, { side: 'right' });
    workbench.moveTab(b, { pane: workbench.panes[1], before: a });
    expect(workbench.panes.map(names)).toEqual([['c.md'], ['b.md', 'a.md']]);
  });

  it('closing the last tab of a pane closes the pane; the document in the other stays', async () => {
    const { platform, workbench, tabs: [a, b, c] } = await threeFiles();
    workbench.moveTab(b, { side: 'right' });
    await workbench.closeTab(b);
    expect(workbench.panes.map(names)).toEqual([['a.md', 'c.md']]);
    expect(platform.owner('/docs/b.md')).toBeNull();
    expect([a, c]).toContain(workbench.tab);
  });

  it('a file opens in the pane it was asked for in, or on a side', async () => {
    const { workbench, tabs: [a, b] } = await threeFiles();
    await workbench.closeTab(workbench.tab);
    workbench.moveTab(b, { side: 'right' });
    const opening = workbench.openPath('/docs/c.md');
    workbench.focusPane(workbench.panes[0]);
    await opening;
    expect(workbench.panes.map(names)).toEqual([['a.md'], ['b.md', 'c.md']]);
    // Dropped: a file already open moves; opened: its tab is shown where it is.
    await workbench.openPaths(['/docs/c.md'], { pane: workbench.panes[0], before: a });
    expect(workbench.panes.map(names)).toEqual([['c.md', 'a.md'], ['b.md']]);
    await workbench.openPath('/docs/b.md');
    expect(workbench.panes.map(names)).toEqual([['c.md', 'a.md'], ['b.md']]);
    expect(workbench.tab).toBe(b);
  });

  it('1.9 two panes come back with their tabs, selection and focus', async () => {
    const { platform, workbench, tabs: [a, b, c] } = await threeFiles();
    workbench.moveTab(b, { side: 'right' });
    workbench.moveTab(c, { side: 'right' });
    workbench.select(b);
    const { snapshot } = platform.session();
    const again = await setup({ files: { '/docs/a.md': 'alpha\n', '/docs/b.md': 'beta\n', '/docs/c.md': 'gamma\n' }, session: snapshot });
    expect(again.workbench.panes.map(names)).toEqual([['a.md'], ['b.md', 'c.md']]);
    expect(again.workbench.tab.doc.path).toBe('/docs/b.md');
    expect(a.tabId).toBe(again.workbench.panes[0].selected.tabId);
  });
});

describe('1.1 windows', () => {
  it('a tab moves with its unsaved text and view; the other window owns, watches and saves the file', async () => {
    const { platform, workbench, tabs: [a, b] } = await threeFiles();
    const second = await secondWindow(platform);
    b.doc.edited('typed');
    b.mode = 'source';
    await workbench.moveToWindow(b, { toLabel: 'doc-second' });
    expect(workbench.panes.map(names)).toEqual([['a.md', 'c.md']]);
    const moved = second.workbench.tab;
    expect(second.workbench.tabs).toEqual([moved]);
    expect(moved.tabId).toBe(b.tabId);
    expect(moved.mode).toBe('source');
    expect(moved.doc.text).toBe('typed');
    expect(moved.doc.dirty).toBe(true);
    expect(moved.doc.frozen).toBe(false);
    expect(platform.owner('/docs/b.md').windowLabel).toBe('doc-second');
    await moved.doc.idle();
    expect(platform.recovery(moved.doc.docId).windowLabel).toBe('doc-second');
    expect(await moved.doc.save()).toBe('saved');
    expect(platform.file('/docs/b.md').text).toBe('typed');
    platform.externalWrite('/docs/b.md', 'outside');
    await moved.doc.idle();
    expect(moved.doc.text).toBe('outside');
    // Nothing left behind writes for it.
    expect(calls(platform, 'write_document')).toHaveLength(0);
    expect(workbench.tabs).toContain(a);
  });

  it('a tab moves to a new window that shows the same folder and nothing else', async () => {
    const { platform, workbench, tabs: [, b] } = await threeFiles();
    await workbench.openFolder('/docs');
    let second;
    platform.core.openWindow = (options) => { second = secondWindow(platform, options); };
    await workbench.moveToWindow(b);
    const { workbench: other } = await second;
    expect(names(other.pane)).toEqual(['b.md']);
    expect(other.workspace).toBe('/docs');
    expect(platform.owner('/docs/b.md').windowLabel).toBe('doc-second');
  });

  it('the tab stays, whole and working, when the other window cannot take it', async () => {
    const { platform, workbench, tabs: [, b] } = await threeFiles();
    const second = await secondWindow(platform);
    second.workbench.freeze();
    b.doc.edited('typed');
    await expect(workbench.moveToWindow(b, { toLabel: 'doc-second' })).rejects.toMatchObject({ code: 'io' });
    expect(workbench.tabs).toContain(b);
    expect(b.doc.frozen).toBe(false);
    expect(platform.owner('/docs/b.md').windowLabel).toBe('doc-memory');
    expect(await b.doc.save()).toBe('saved');
    expect(platform.file('/docs/b.md').text).toBe('typed');
  });

  it('closing the window waits for a tab on its way out', async () => {
    const { platform, workbench, tabs: [, b] } = await threeFiles();
    const second = await secondWindow(platform);
    second.platform.hold('transfer_owner');
    const moving = workbench.moveToWindow(b, { toLabel: 'doc-second' });
    await until(() => calls(second.platform, 'transfer_owner').length === 1, 'the transfer');
    const closing = platform.requestClose();
    second.platform.resume('transfer_owner');
    await moving;
    expect((await closing).snapshot.panes[0].tabs.map((tab) => tab.path)).toEqual(['/docs/a.md', '/docs/c.md']);
    expect(second.workbench.tab.tabId).toBe(b.tabId);
  });

  it('a change on disk during the move is seen afterwards', async () => {
    const { platform, workbench, tabs: [, b] } = await threeFiles();
    const second = await secondWindow(platform);
    second.platform.hold('watch');
    const moving = workbench.moveToWindow(b, { toLabel: 'doc-second' });
    await until(() => calls(second.platform, 'watch').length === 1, 'the watch');
    platform.externalWrite('/docs/b.md', 'outside');
    second.platform.resume('watch');
    await moving;
    await until(() => second.workbench.tab.doc.text === 'outside', 'the new text');
  });

  it('a window whose last tab goes to another closes; closing the last document keeps the window and its folder', async () => {
    const { platform, workbench } = await setup();
    const second = await secondWindow(platform);
    const a = await openFile(second.workbench, '/docs/a.md');
    await second.workbench.moveToWindow(a, { toLabel: 'doc-memory' });
    await until(() => second.platform.state.closed, 'the empty window to close');
    expect(workbench.tab.tabId).toBe(a.tabId);
    await workbench.openFolder('/docs');
    workbench.tab.doc.edited('edited');
    await workbench.closeTab();
    expect(platform.file('/docs/a.md').text).toBe('edited');
    expect(names(workbench.pane)).toEqual(['blank']);
    expect(workbench.workspace).toBe('/docs');
    expect(platform.state.closed).toBe(false);
    // The empty tab takes the next file; closing it on its own closes the window, which opens there again.
    await openFile(workbench, '/docs/b.md');
    expect(names(workbench.pane)).toEqual(['b.md']);
    await workbench.closeTab();
    await workbench.closeTab();
    await until(() => platform.state.closed, 'the window to close');
    expect(platform.session().snapshot.workspace).toBe('/docs');
  });

  it('a file open in another window is shown there', async () => {
    const { platform, workbench, tabs: [a, , c] } = await threeFiles();
    const second = await secondWindow(platform);
    expect(workbench.tab).toBe(c);
    await second.workbench.openPath('/docs/a.md');
    expect(workbench.tab).toBe(a);
    expect(names(second.workbench.pane)).toEqual(['welcome']);
  });
});
