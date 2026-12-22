import { describe, it, expect, vi } from 'vitest';
import { createMemoryPlatform } from '../../src/platform/memory.js';
import { Workbench } from '../../src/lib/workbench.svelte.js';
import { GitStatus, folderTitle, searchFiles } from '../../src/lib/folder.svelte.js';
import { merged } from '../../src/lib/merged.js';
import { calls, openFile, settle, setup, until } from './helpers.js';

const names = (workbench) => workbench.tabs.map((tab) => tab.doc.path?.split('/').slice(-2).join('/') ?? tab.doc.origin);
const files = {
  '/p/alpha/one.md': 'one', '/p/alpha/two.md': 'two', '/p/alpha/three.md': 'three',
  '/p/beta/one.md': 'beta one', '/p/beta/two.md': 'beta two',
};

/** A window on alpha with these files open, in tabs of their own. */
async function inAlpha(...open) {
  const { platform, workbench } = await setup({ files });
  await workbench.openFolder('/p/alpha');
  const tabs = [];
  for (const name of open) tabs.push(await openFile(workbench, `/p/alpha/${name}.md`, { newTab: tabs.length > 0 }));
  return { platform, workbench, tabs };
}

async function secondWindow(platform, options = {}) {
  const other = createMemoryPlatform({ peer: platform, windowLabel: 'doc-second', ...options });
  const workbench = new Workbench(other);
  await workbench.init();
  return { platform: other, workbench };
}

describe('2.3 file search', () => {
  const file = (name) => ({ name, path: name, open: 'reader' });
  const tree = [
    { name: '设计', path: '', children: [{ name: '草稿', path: '', children: [file('README.md')] }, file('使用说明.txt')] },
    file('README.md'), file('设计方案.md'), file('Résumé.md'),
  ];
  const hits = (query) => searchFiles(query, tree).map(({ node, folder }) => (folder ? `${folder}/${node.name}` : node.name));

  it('finds names first, then paths inside the folder, in the order of the tree', () => {
    expect(hits('草稿/read')).toEqual(['设计/草稿/README.md']);
    expect(hits('草稿\\read')).toEqual(['设计/草稿/README.md']);
    expect(hits('  readME.MD ')).toEqual(['设计/草稿/README.md', 'README.md']);
    expect(hits('设')).toEqual(['设计方案.md', '设计/草稿/README.md', '设计/使用说明.txt']);
    expect(hits('resume')).toEqual(['Résumé.md']);
    expect(hits(' \n ')).toEqual([]);
  });
});

describe('2.6 Git status', () => {
  const git = new GitStatus({ entries: { 'a/b/f.md': 'modified', 'newdir/': 'untracked', 'dist/': 'ignored' }, dirtyFolders: ['a', 'a/b', 'newdir'] });

  it('an untracked or ignored folder covers everything inside', () => {
    expect(git.stateOf('a/b/f.md')).toBe('modified');
    expect(git.stateOf('a/b/clean.md')).toBeNull();
    expect(git.stateOf('newdir')).toBe('untracked');
    expect(git.stateOf('newdir/deep/n.md')).toBe('untracked');
    expect(git.stateOf('dist/app/o.md')).toBe('ignored');
    expect(new GitStatus({ entries: { '': 'untracked' }, dirtyFolders: [] }).stateOf('a/b.md')).toBe('untracked');
  });

  it('folders with changes inside are marked, ignored ones are not', () => {
    expect(['a', 'a/b', 'newdir', 'newdir/deep', 'dist', 'dist/app', 'other'].filter((path) => git.containsChanges(path))).toEqual(['a', 'a/b', 'newdir', 'newdir/deep']);
  });

  it('is read after the scan and after each save', async () => {
    const { platform, workbench, tabs: [one] } = await inAlpha('one');
    await until(() => calls(platform, 'git_status').length === 1, 'the first status');
    one.doc.edited('typed');
    await one.doc.save();
    await until(() => calls(platform, 'git_status').length === 2, 'the status after the save');
    expect(workbench.folder.git).toBeNull();
  });

  it('calls during a run share one more run, begun after them', async () => {
    let ends = [];
    const job = vi.fn(() => new Promise((resolve) => { ends.push(resolve); }));
    const run = merged(job);
    const first = run();
    const [second, third] = [run(), run()];
    expect(job).toHaveBeenCalledTimes(1);
    ends[0]('old');
    expect(await first).toBe('old');
    await settle();
    expect(job).toHaveBeenCalledTimes(2);
    ends[1]('new');
    expect(await Promise.all([second, third])).toEqual(['new', 'new']);
  });
});

describe('2.7 recent folders', () => {
  it('switching away closes the tabs and coming back restores them, with the selection', async () => {
    const { platform, workbench } = await inAlpha('one', 'two', 'three');
    workbench.select(workbench.tabs[1]);
    await workbench.openFolder('/p/beta');
    expect(workbench.workspace).toBe('/p/beta');
    expect(names(workbench)).toEqual(['blank']);
    expect(platform.owner('/p/alpha/one.md')).toBeNull();
    await openFile(workbench, '/p/beta/one.md');
    await workbench.openFolder('/p/alpha');
    expect(names(workbench)).toEqual(['alpha/one.md', 'alpha/two.md', 'alpha/three.md']);
    expect(workbench.doc.path).toBe('/p/alpha/two.md');
    expect(workbench.recent.folders).toEqual(['/p/alpha', '/p/beta']);
    // Coming back is not a new use of the files.
    expect(workbench.recent.files[0]).toBe('/p/beta/one.md');
    expect(platform.owner('/p/alpha/two.md').tabId).toBe(workbench.tab.tabId);
    expect(workbench.switching).toBe(false);
  });

  it('a window without a folder keeps its documents; one with only empty pages gets the folder’s tabs', async () => {
    const { workbench } = await setup({ files });
    await openFile(workbench, '/p/beta/two.md');
    await workbench.openFolder('/p/beta');
    expect(names(workbench)).toEqual(['beta/two.md']);
    await workbench.closeFolder();
    expect(workbench.workspace).toBeNull();
    expect(names(workbench)).toEqual(['blank']);
    await workbench.openFolder('/p/beta');
    expect(names(workbench)).toEqual(['beta/two.md']);
  });

  it('a folder taken off the list opens clean', async () => {
    const { platform, workbench } = await inAlpha('one');
    await workbench.openFolder('/p/beta');
    await platform.invoke('remove_recent_folder', { path: '/p/alpha' });
    await workbench.openFolder('/p/alpha');
    expect(names(workbench)).toEqual(['blank']);
  });

  it('files open in another window stay there, and files that are gone are left out', async () => {
    const { platform, workbench } = await inAlpha('one', 'two', 'three');
    await workbench.openFolder('/p/beta');
    const second = await secondWindow(platform);
    await openFile(second.workbench, '/p/alpha/one.md');
    platform.externalDelete('/p/alpha/three.md');
    await workbench.openFolder('/p/alpha');
    expect(names(workbench)).toEqual(['alpha/two.md']);
    expect(platform.owner('/p/alpha/one.md').windowLabel).toBe('doc-second');
    expect(platform.state.focused).toBeUndefined();
  });

  it('a folder shown in another window comes to the front there; a new window brings its tabs back', async () => {
    const { platform, workbench } = await inAlpha('one', 'two');
    await workbench.openFolder('/p/beta');
    let opening;
    platform.core.openWindow = (options) => { opening = secondWindow(platform, options); };
    await workbench.openFolder('/p/alpha', { newWindow: true });
    const second = await opening;
    expect(second.workbench.workspace).toBe('/p/alpha');
    expect(names(second.workbench)).toEqual(['alpha/one.md', 'alpha/two.md']);
    await workbench.openFolder('/p/alpha');
    expect(platform.state.focused).toBe('doc-second');
    expect(workbench.workspace).toBe('/p/beta');
  });

  it('closing the window remembers the tabs; a new window only shares the folder', async () => {
    const { platform, workbench } = await inAlpha('one');
    let opening;
    platform.core.openWindow = (options) => { opening = secondWindow(platform, options); };
    await workbench.newWindow();
    const second = await opening;
    expect(second.workbench.workspace).toBe('/p/alpha');
    expect(names(second.workbench)).toEqual(['blank']);
    await platform.requestClose();
    expect(platform.core.folderTabs.get('/p/alpha').panes[0].tabs.map((tab) => tab.path)).toEqual(['/p/alpha/one.md']);
  });

  it('a folder that is gone is reported and leaves the list', async () => {
    const { platform, workbench } = await setup({ files, recentFolders: ['/p/gone', '/p/beta'] });
    platform.message = vi.fn(async () => {});
    await workbench.openFolder('/p/gone');
    expect(platform.message).toHaveBeenCalledTimes(1);
    expect(workbench.recent.folders).toEqual(['/p/beta']);
    expect(workbench.workspace).toBeNull();
  });

  it('closing the window during a switch waits for it', async () => {
    const { platform, workbench } = await inAlpha('one');
    platform.hold('add_recent_folder');
    const switching = workbench.openFolder('/p/beta');
    await until(() => calls(platform, 'add_recent_folder').length === 2, 'the switch');
    const closing = platform.requestClose();
    await settle();
    platform.resume('add_recent_folder');
    await switching;
    expect((await closing).snapshot).toMatchObject({ workspace: '/p/beta', panes: [{ tabs: [{ origin: 'blank' }] }] });
  });

  it('two folders of the same name show where they are', () => {
    const list = ['/a/docs', '/b/docs', '/b/notes'];
    expect(list.map((path) => folderTitle(path, list))).toEqual(['docs — /a', 'docs — /b', 'notes']);
    expect(folderTitle('C:\\work\\docs', ['C:\\work\\docs', 'D:\\docs'])).toBe('docs — C:\\work');
  });
});

describe('2.8 the same questions before a switch as before a quit', () => {
  it('files save and the selection is what is remembered', async () => {
    const { platform, workbench, tabs: [one] } = await inAlpha('one', 'two');
    one.doc.edited('edited');
    await workbench.openFolder('/p/beta');
    expect(platform.file('/p/alpha/one.md').text).toBe('edited');
    await workbench.openFolder('/p/alpha');
    expect(workbench.doc.path).toBe('/p/alpha/two.md');
  });

  it('cancelling leaves everything as it was, with the draft asked about in front', async () => {
    const { platform, workbench } = await inAlpha('one', 'two');
    const drafts = [];
    for (const text of ['first', 'second']) {
      workbench.newTab();
      drafts.push(workbench.newNote());
      drafts.at(-1).doc.edited(text);
    }
    workbench.select(workbench.tabs[0]);
    const answers = ['no', 'cancel'];
    platform.ask3 = vi.fn(async () => answers.shift());
    await workbench.openFolder('/p/beta');
    expect(workbench.workspace).toBe('/p/alpha');
    expect(workbench.tabs).toHaveLength(4);
    expect(workbench.tab).toBe(drafts[1]);
    // Answered "Don't save", but it is not gone: it stays unsaved.
    expect(drafts.map(({ doc }) => [doc.dirty, doc.frozen])).toEqual([[true, false], [true, false]]);
    expect(platform.recovery(drafts[0].doc.docId).text).toBe('first');
    expect(workbench.recent.folders).toEqual(['/p/alpha']);
  });

  it('"Don’t save" on every draft goes through and leaves no recovery record', async () => {
    const { platform, workbench } = await inAlpha();
    const draft = workbench.newNote();
    draft.doc.edited('draft');
    await draft.doc.idle();
    platform.ask3 = vi.fn(async () => 'no');
    await workbench.openFolder('/p/beta');
    expect(names(workbench)).toEqual(['blank']);
    expect(platform.recoveryRecords()).toEqual([]);
  });

  it('a file that cannot be saved stops the switch and stays in front', async () => {
    const { platform, workbench, tabs: [one] } = await inAlpha('one', 'two');
    one.doc.edited('edited');
    platform.failNext('write_document', 'permission-denied');
    await workbench.openFolder('/p/beta');
    expect(workbench.workspace).toBe('/p/alpha');
    expect(names(workbench)).toEqual(['alpha/one.md', 'alpha/two.md']);
    expect(workbench.tab).toBe(one);
    expect(one.doc.dirty).toBe(true);
    expect(one.doc.frozen).toBe(false);
    expect(workbench.message.text).toContain('permission-denied');
  });

  it('a tab from another window is not taken during the switch', async () => {
    const { platform, workbench } = await inAlpha('one');
    const second = await secondWindow(platform);
    const beta = await openFile(second.workbench, '/p/beta/one.md');
    second.workbench.newTab();
    platform.hold('add_recent_folder');
    const switching = workbench.openFolder('/p/beta');
    await until(() => calls(platform, 'add_recent_folder').length === 2, 'the switch');
    await expect(second.workbench.moveToWindow(beta, { toLabel: 'doc-memory' })).rejects.toMatchObject({ code: 'io' });
    platform.resume('add_recent_folder');
    await switching;
    expect(second.workbench.tabs).toContain(beta);
  });
});
