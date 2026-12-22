import { describe, it, expect } from 'vitest';
import { fuzzyScore, rank } from '../../src/lib/fuzzy.js';
import { findNote, wikiLinks } from '../../src/lib/wiki.js';
import { lineDiff } from '../../src/lib/versions.js';
import { renderMarkdown } from '../../src/render.js';
import { calls, openFile, settle, setup, until } from './helpers.js';
import { createMemoryPlatform } from '../../src/platform/memory.js';
import { Workbench } from '../../src/lib/workbench.svelte.js';

describe('3.1 quick open', () => {
  it('letters match in order, names before places, starts of words first', () => {
    expect(fuzzyScore('xyz', 'readme.md')).toBeNull();
    expect(fuzzyScore('dr', 'readme')).toBeNull();
    const files = ['/ws/api-design.md', '/ws/a/plain.md', '/ws/zeta/design/x.md', '/ws/adept.md'];
    const found = rank('ad', files, (p) => p.split('/').pop(), (p) => p);
    expect(found[0]).toBe('/ws/adept.md');
    expect(rank('design', files, (p) => p.split('/').pop(), (p) => p)).toEqual(['/ws/api-design.md', '/ws/zeta/design/x.md']);
    expect(rank(' ', files, (p) => p, (p) => p)).toBe(files);
  });
});

describe('3.3 wiki links', () => {
  const links = (text) => [...renderMarkdown(text).fragment.querySelectorAll('a.wiki')].map((a) => [a.dataset.wiki, a.textContent]);

  it('targets and labels', () => {
    expect(wikiLinks('See [[Ideas]] and [[notes/Plan|the plan]], not [[]] or [x].').map(({ target, label }) => [target, label])).toEqual([['Ideas', 'Ideas'], ['notes/Plan', 'the plan']]);
    expect(links('See [[Ideas#Part]] and **[[notes/Plan|the plan]]**.')).toEqual([['Ideas#Part', 'Ideas#Part'], ['notes/Plan', 'the plan']]);
    expect(renderMarkdown('# About [[Ideas]]').outline[0].title).toBe('About Ideas');
  });

  it('code, real links, references and footnotes stay as they are', () => {
    for (const text of ['`[[Ideas]]`', '    [[Ideas]]', '[[1]](https://x.test)', '[see [[Ideas]] here](https://x.test)', '[[ref]]\n\n[ref]: https://x.test', '[[^1]]\n\n[^1]: note', '\\[[Ideas]]']) expect(links(text), text).toEqual([]);
  });

  it('finds a note by its name or the end of its path', () => {
    const files = ['C:\\ws\\sub\\Ideas.md', 'C:\\ws\\v1.2.md', 'C:\\ws\\data.json'];
    expect(findNote('ideas', files)).toBe(files[0]);
    expect(findNote('sub/Ideas.md', files)).toBe(files[0]);
    expect(findNote('other/Ideas', files)).toBeNull();
    expect(findNote('v1.2', files)).toBe(files[1]);
    expect(findNote('data.json', files)).toBe(files[2]);
    expect(findNote('deas', files)).toBeNull();
  });

  it('opens the note beside, then one in the folder, or offers to create it', async () => {
    const { platform, workbench } = await setup({ files: { '/ws/a/one.md': '1', '/ws/a/Plan.md': 'near', '/ws/b/Plan.md': 'far', '/ws/b/Ideas.md': 'ideas' } });
    await workbench.openFolder('/ws');
    const tab = await openFile(workbench, '/ws/a/one.md');
    await until(() => workbench.folder.tree.length);
    await workbench.openWikiLink('Plan', tab);
    expect(workbench.doc.path).toBe('/ws/a/Plan.md');
    await workbench.openWikiLink('ideas#Part', tab);
    expect(workbench.doc.path).toBe('/ws/b/Ideas.md');
    const asked = [];
    platform.confirm = async (text) => { asked.push(text); return asked.length > 1; };
    await workbench.openWikiLink('new/Topic', tab);
    expect(platform.file('/ws/a/new/Topic.md')).toBeNull();
    await workbench.openWikiLink('new/Topic', tab);
    expect(platform.file('/ws/a/new/Topic.md').text).toBe('# Topic\n\n');
    expect(workbench.doc.path).toBe('/ws/a/new/Topic.md');
  });
});

describe('3.4 version history', () => {
  it('lines added, removed and kept', () => {
    expect(lineDiff('a\nb\nc', 'a\nx\nc\nd').map(({ kind, text }) => kind[0] + text)).toEqual(['sa', 'rb', 'ax', 'sc', 'ad']);
    expect(lineDiff('a', 'a')).toEqual([{ kind: 'same', text: 'a' }]);
  });
});

describe('3.5 all tabs', () => {
  it('lists and closes the tabs of other windows; a draft there asks in front', async () => {
    const { platform, workbench } = await setup({ files: { '/ws/one.md': '1' } });
    const second = createMemoryPlatform({ peer: platform, windowLabel: 'doc-second' });
    const other = new Workbench(second);
    await other.init();
    await other.openPath('/ws/one.md');
    other.newNote();
    other.doc.edited('draft');
    const [window] = await workbench.invoke('other_windows', { windowLabel: workbench.windowLabel });
    expect(window.snapshot.panes[0].tabs.map((tab) => tab.path)).toEqual(['/ws/one.md', null]);
    const [file, note] = window.snapshot.panes[0].tabs;
    await workbench.invoke('close_tab_in', { windowLabel: 'doc-second', tabId: file.tabId });
    await until(() => other.tabs.length === 1);
    expect(second.state.focused).toBeUndefined();
    second.ask3 = async () => 'no';
    await workbench.invoke('close_tab_in', { windowLabel: 'doc-second', tabId: note.tabId });
    await until(() => other.doc.origin !== 'note');
    expect(second.state.focused).toBe('doc-second');
  });
});

describe('3.13 files', () => {
  it('a duplicate has the text on screen and opens in its own tab', async () => {
    const { platform, workbench } = await setup({ files: { '/ws/one.md': 'disk' } });
    const tab = await openFile(workbench, '/ws/one.md');
    tab.doc.edited('typed');
    await workbench.duplicate(tab.doc.path);
    expect(workbench.doc.path).toBe('/ws/one copia.md');
    expect(platform.file('/ws/one copia.md').text).toBe('typed');
    expect(workbench.tabs).toHaveLength(2);
  });

  it('closing the others stops at the one that stays', async () => {
    const { platform, workbench } = await setup({ files: { '/ws/one.md': '1', '/ws/two.md': '2' } });
    const keep = await openFile(workbench, '/ws/one.md');
    await openFile(workbench, '/ws/two.md', { newTab: true });
    workbench.newNote();
    workbench.doc.edited('draft');
    platform.ask3 = async () => 'cancel';
    await workbench.closeOthers(keep);
    expect(workbench.tabs).toHaveLength(2);
    platform.ask3 = async () => 'no';
    await workbench.closeOthers(keep);
    expect(workbench.tabs).toEqual([keep]);
  });

  it('a file open in another window is shown there, at the line', async () => {
    const { platform, workbench } = await setup({ files: { '/ws/one.md': '1\n2\n3' } });
    const second = createMemoryPlatform({ peer: platform, windowLabel: 'doc-second' });
    const other = new Workbench(second);
    await other.init();
    await other.openPath('/ws/one.md');
    await workbench.openPath('/ws/one.md', { line: 2 });
    await settle();
    expect(calls(platform, 'focus_window').at(-1).args).toMatchObject({ windowLabel: 'doc-second', line: 2 });
    expect(other.tab.goTo).toEqual({ line: 2, exact: true });
  });
});
