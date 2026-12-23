// Code review round 1 (windows-sync): each case failed before its fix.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { AUTOSAVE_DELAY, RECOVERY_IDLE, RECOVERY_MAX } from '../../src/lib/document.svelte.js';
import { createMemoryPlatform } from '../../src/platform/memory.js';
import { Workbench } from '../../src/lib/workbench.svelte.js';
import { linkedPath } from '../../src/lib/paths.js';
import { createEditor } from '../../src/editor.js';
import { setup, openFile, until, settle, calls } from './helpers.js';

afterEach(() => { vi.useRealTimers(); });

/** An editor showing `doc`, wired as the app wires it: text changes reach `doc.edited`. */
function boundEditor(doc) {
  const parent = document.createElement('div');
  document.body.append(parent);
  const editor = createEditor(parent, { onChange: (owner, update) => owner.edited(update.state.doc.toString()) });
  editor.restore(editor.createState(doc.text, doc, 'source'), 'source');
  return editor;
}

const type = (editor, text) => editor.view.dispatch({ changes: { from: 0, insert: text } });

const sessionWith = (...paths) => ({
  panes: [{ tabs: paths.map((path, i) => ({ tabId: `t-${i}`, path, link: null, origin: 'file', mode: 'read', scroll: 0 })), selected: 't-0' }],
  focusedPane: 0,
  workspace: null,
});

describe('reading the file while the user types', () => {
  it('#1 r2: from "discard and reload" on, typing does not get in, even while the reload waits its turn', async () => {
    const { platform, workbench } = await setup();
    const tab = await openFile(workbench, '/docs/a.md');
    const { doc } = tab;
    const editor = boundEditor(doc);
    platform.hold('write_recovery');
    type(editor, 'mine ');
    const reloading = workbench.reload(tab, { ask: false });
    type(editor, 'typed while queued ');
    // Refused at once, not shown and then wiped by the reload.
    expect(editor.text).toBe('mine alpha\n');
    expect(doc.version).toBe(1);
    platform.resume('write_recovery');
    await reloading;
    expect(doc.text).toBe('alpha\n');
    expect(doc.dirty).toBe(false);
    // The app shows the reloaded text in a fresh state (view.documentReplaced); typing works again.
    editor.restore(editor.createState(doc.text, doc, 'source'), 'source');
    type(editor, 'after ');
    expect(doc.text).toBe('after alpha\n');
  });

  it('#1 typing while an outside change is read is kept and the next save is a conflict', async () => {
    const { platform, workbench } = await setup();
    const { doc } = await openFile(workbench, '/docs/a.md');
    platform.hold('read_document');
    platform.externalWrite('/docs/a.md', 'theirs\n');
    await until(() => calls(platform, 'read_document').length === 2, 'external change reads');
    doc.edited('typed');
    platform.resume('read_document');
    await doc.idle();
    expect(doc.text).toBe('typed');
    expect(await doc.save()).toBe('conflict');
    expect(platform.file('/docs/a.md').text).toBe('theirs\n');
  });
});

describe('closing a tab', () => {
  it('#2 from Ctrl+W on, typing does not get in; what was typed before is saved', async () => {
    const { platform, workbench } = await setup();
    const tab = await openFile(workbench, '/docs/a.md');
    const editor = boundEditor(tab.doc);
    type(editor, 'first ');
    platform.hold('write_document');
    const closing = workbench.closeTab(tab);
    await until(() => calls(platform, 'write_document').length === 1, 'save starts');
    type(editor, 'second ');
    platform.resume('write_document');
    expect(await closing).toBe(true);
    expect(platform.file('/docs/a.md').text).toBe('first alpha\n');
    expect(editor.text).toBe('first alpha\n');
    expect(workbench.tabs).not.toContain(tab);
  });

  it('#2 r2: "Don\'t save" on a draft: typing during the discard does not get in', async () => {
    const { platform, workbench } = await setup();
    const tab = workbench.newNote();
    const editor = boundEditor(tab.doc);
    type(editor, 'draft ');
    await tab.doc.idle();
    platform.ask3 = vi.fn(async () => 'no');
    platform.hold('delete_recovery');
    const closing = workbench.closeTab(tab);
    await until(() => calls(platform, 'delete_recovery').length === 1, 'discard starts');
    type(editor, 'more ');
    platform.resume('delete_recovery');
    expect(await closing).toBe(true);
    expect(editor.text).not.toContain('more');
    expect(platform.recovery(tab.doc.docId)).toBeNull();
  });

  it('#11 r2: Ctrl+W while an autosave is writing closes once it is done', async () => {
    const { platform, workbench } = await setup();
    const tab = await openFile(workbench, '/docs/a.md');
    tab.doc.edited('edited');
    platform.hold('write_document');
    const autosave = tab.doc.save();
    await until(() => calls(platform, 'write_document').length === 1, 'autosave writes');
    const closing = workbench.closeTab(tab);
    platform.resume('write_document');
    await autosave;
    expect(await closing).toBe(true);
    expect(workbench.tabs).not.toContain(tab);
  });

  it('#3 r2: a tab being closed is not taken over by the next new note', async () => {
    const { workbench } = await setup();
    const first = workbench.tab;
    const draft = workbench.newTab();
    draft.doc.edited('keep me');
    workbench.select(first);
    let release;
    first.doc.queue(() => new Promise((resolve) => { release = resolve; }));
    const closing = workbench.closeTab(first);
    workbench.select(first);
    const note = workbench.newNote();
    await until(() => release, 'chain busy');
    release();
    expect(await closing).toBe(true);
    expect(workbench.tabs).toEqual([draft, note]);
  });

  it('#3 a second Ctrl+W on the same tab does not close another one', async () => {
    const { platform, workbench } = await setup();
    const a = await openFile(workbench, '/docs/a.md');
    const b = await openFile(workbench, '/docs/b.md', { newTab: true });
    workbench.select(a);
    a.doc.edited('edited');
    platform.hold('write_document');
    const first = workbench.closeTab(a);
    const second = workbench.closeTab(a);
    platform.resume('write_document');
    expect(await first).toBe(true);
    expect(await second).toBe(false);
    expect(workbench.tabs).toEqual([b]);
  });
});

describe('dialogs and autosave', () => {
  it('#4 no autosave while "discard and reload?" is asked; the file keeps its text', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { platform, workbench } = await setup();
    const tab = await openFile(workbench, '/docs/a.md');
    tab.doc.edited('to be thrown away');
    let answer;
    platform.confirm = () => new Promise((resolve) => { answer = resolve; });
    const reloading = workbench.reload(tab);
    await until(() => answer, 'dialog');
    vi.advanceTimersByTime(AUTOSAVE_DELAY * 3);
    await settle();
    expect(calls(platform, 'write_document')).toHaveLength(0);
    answer(true);
    await reloading;
    expect(platform.file('/docs/a.md').text).toBe('alpha\n');
    expect(tab.doc.text).toBe('alpha\n');
  });

  it('#4 r2: an autosave already queued when Ctrl+R asks is void', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { platform, workbench } = await setup();
    const tab = await openFile(workbench, '/docs/a.md');
    platform.hold('write_recovery');
    tab.doc.edited('to be thrown away');
    vi.advanceTimersByTime(AUTOSAVE_DELAY);
    let answer;
    platform.confirm = () => new Promise((resolve) => { answer = resolve; });
    const reloading = workbench.reload(tab);
    platform.resume('write_recovery');
    await until(() => answer, 'dialog');
    await settle();
    answer(true);
    await reloading;
    expect(calls(platform, 'write_document')).toHaveLength(0);
    expect(platform.file('/docs/a.md').text).toBe('alpha\n');
  });

  it('#4 cancelling the dialog lets autosave go on', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { platform, workbench } = await setup();
    const tab = await openFile(workbench, '/docs/a.md');
    tab.doc.edited('kept');
    platform.confirm = async () => false;
    await workbench.reload(tab);
    vi.advanceTimersByTime(AUTOSAVE_DELAY);
    await until(() => platform.file('/docs/a.md').text === 'kept', 'autosave');
  });

  it('#17 typing during the first Save As is autosaved to the new file', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { platform, workbench } = await setup();
    const tab = workbench.newNote();
    tab.doc.edited('one');
    platform.saveDialog = async () => '/docs/n.md';
    platform.hold('save_as');
    const saving = workbench.saveAs(tab);
    await until(() => calls(platform, 'save_as').length === 1, 'save as starts');
    tab.doc.edited('two');
    platform.resume('save_as');
    await saving;
    expect(tab.doc.dirty).toBe(true);
    vi.advanceTimersByTime(AUTOSAVE_DELAY);
    await until(() => platform.file('/docs/n.md').text === 'two', 'autosave to the new file');
    await until(() => !tab.doc.dirty, 'the document is clean');
  });
});

describe('throwing a draft away', () => {
  it('#18 a recovery timer due during the delete does not bring the record back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { platform, workbench } = await setup();
    const { doc } = workbench.newNote();
    doc.edited('a');
    await doc.idle();
    doc.edited('ab');
    platform.hold('delete_recovery');
    const discarding = doc.discard();
    vi.advanceTimersByTime(RECOVERY_IDLE + RECOVERY_MAX);
    platform.resume('delete_recovery');
    await discarding;
    await doc.idle();
    expect(platform.recovery(doc.docId)).toBeNull();
  });

  it('#12 a failed delete at quit-commit still lets the app quit', async () => {
    const { platform, workbench } = await setup();
    const { doc } = workbench.newNote();
    doc.edited('draft');
    await doc.idle();
    platform.ask3 = vi.fn(async () => 'no');
    platform.failNext('delete_recovery', 'permission-denied');
    await platform.invoke('request_quit');
    await until(() => platform.state.quit, 'quit');
  });
});

describe('quit called off', () => {
  it('#19 the reason from quit-abort is shown', async () => {
    const { platform, workbench } = await setup();
    await platform.lifecycle('quit-prepare');
    platform.abort('quit-abort', { message: 'disk full' });
    await settle();
    expect(workbench.frozen).toBe(false);
    expect(workbench.message.text).toContain('disk full');
  });

  it('#19 a file in conflict is left on screen', async () => {
    const { platform, workbench } = await setup();
    const a = await openFile(workbench, '/docs/a.md');
    const b = await openFile(workbench, '/docs/b.md', { newTab: true });
    a.doc.edited('mine');
    platform.writeFile('/docs/a.md', 'theirs');
    workbench.select(b);
    await platform.invoke('request_quit');
    await until(() => platform.state.replies.length === 1, 'reply');
    await settle();
    expect(platform.state.quit).toBe(false);
    expect(workbench.tab).toBe(a);
    expect(a.doc.conflict).not.toBeNull();
  });
});

describe('window start', () => {
  it('#11 a session file whose folder is gone is reported; the rest opens and input is allowed', async () => {
    const platform = createMemoryPlatform({ files: { '/docs/a.md': 'alpha' }, session: sessionWith('/gone/x.md', '/docs/a.md') });
    platform.failNext('claim_open', 'not-found', { message: '/gone' });
    const workbench = new Workbench(platform);
    await workbench.init();
    expect(workbench.ready).toBe(true);
    expect(workbench.tabs.map((tab) => tab.doc.path)).toEqual(['/docs/a.md']);
    expect(workbench.message.text).toContain('x.md');
  });

  it('#15 a file handed over while tabs are restored opens after them', async () => {
    const platform = createMemoryPlatform({ files: { '/docs/a.md': 'alpha', '/docs/b.md': 'beta' }, session: sessionWith('/docs/a.md') });
    platform.hold('read_document');
    const workbench = new Workbench(platform);
    const starting = workbench.init();
    await until(() => calls(platform, 'read_document').length === 1, 'restore reads');
    platform.emit('open-paths', { paths: ['/docs/b.md'] });
    platform.resume('read_document');
    await starting;
    await until(() => workbench.tabs.length === 2, 'handed-over file');
    expect(workbench.tabs.map((tab) => tab.doc.path)).toEqual(['/docs/a.md', '/docs/b.md']);
  });

  it('#15 r2: a close that comes after a hand-over during restore waits for that file', async () => {
    const platform = createMemoryPlatform({ files: { '/docs/a.md': 'alpha', '/docs/b.md': 'beta' }, session: sessionWith('/docs/a.md') });
    platform.hold('read_document');
    const workbench = new Workbench(platform);
    const starting = workbench.init();
    await until(() => calls(platform, 'read_document').length === 1, 'restore reads');
    platform.emit('open-paths', { paths: ['/docs/b.md'] });
    const closing = platform.requestClose();
    platform.resume('read_document');
    await starting;
    const reply = await closing;
    expect(reply.snapshot.panes[0].tabs.map((tab) => tab.path)).toEqual(['/docs/a.md', '/docs/b.md']);
  });

  it('#15 r2: a file dropped during restore opens after the restored tabs', async () => {
    const platform = createMemoryPlatform({ files: { '/docs/a.md': 'alpha', '/docs/b.md': 'beta' }, session: sessionWith('/docs/a.md') });
    platform.hold('read_document');
    const workbench = new Workbench(platform);
    const starting = workbench.init();
    await until(() => calls(platform, 'read_document').length === 1, 'restore reads');
    const dropped = workbench.openPaths(['/docs/b.md']);
    platform.resume('read_document');
    await starting;
    await dropped;
    expect(workbench.tabs.map((tab) => tab.doc.path)).toEqual(['/docs/a.md', '/docs/b.md']);
  });

  it('#24 restoring the session leaves the recent files as they were', async () => {
    const platform = createMemoryPlatform({ files: { '/docs/a.md': 'alpha' }, session: sessionWith('/docs/a.md') });
    const workbench = new Workbench(platform);
    await workbench.init();
    expect(workbench.tabs).toHaveLength(1);
    expect(calls(platform, 'add_recent_file')).toHaveLength(0);
  });
});

describe('#22 local Markdown links', () => {
  it('resolve beside the document, on POSIX and Windows paths', () => {
    expect(linkedPath('/docs/a/readme.md', 'chapter.md')).toBe('/docs/a/chapter.md');
    expect(linkedPath('/docs/a/readme.md', '../b/./x.md')).toBe('/docs/b/x.md');
    expect(linkedPath('/docs/a/readme.md', '/abs/y.md')).toBe('/abs/y.md');
    expect(linkedPath('C:\\docs\\readme.md', 'sub/x.md')).toBe('C:\\docs\\sub\\x.md');
    expect(linkedPath('C:\\docs\\a\\readme.md', '..\\x.md')).toBe('C:\\docs\\x.md');
    expect(linkedPath('\\\\server\\share\\readme.md', 'x.md')).toBe('\\\\server\\share\\x.md');
    expect(linkedPath('\\\\server\\share\\a\\readme.md', '..\\..\\x.md')).toBe('\\\\server\\share\\x.md');
    expect(linkedPath('C:\\docs\\readme.md', '//server/share/next.md')).toBe('\\\\server\\share\\next.md');
    expect(linkedPath('/docs/a/readme.md', '/docs/../next.md')).toBe('/next.md');
  });
});

describe('code review round 3', () => {
  it('#2 a second reload while the first holds the document returns at once and does not release it', async () => {
    const { platform, workbench } = await setup();
    const tab = await openFile(workbench, '/docs/a.md');
    platform.hold('read_document');
    const first = workbench.reload(tab, { ask: false });
    await workbench.reload(tab, { ask: false });
    expect(tab.doc.frozen).toBe(true);
    platform.resume('read_document');
    await first;
    expect(tab.doc.frozen).toBe(false);
  });

  it('#8 a failing reload question still lets go of the document', async () => {
    const { platform, workbench } = await setup();
    const tab = await openFile(workbench, '/docs/a.md');
    tab.doc.edited('edited');
    platform.confirm = async () => { throw new Error('dialog failed'); };
    await expect(workbench.reload(tab)).rejects.toThrow('dialog failed');
    expect(tab.doc.frozen).toBe(false);
  });

  it('#3 Save As checks the target when it is chosen, not after the queue', async () => {
    const { platform, workbench } = await setup();
    const { doc } = workbench.newNote();
    doc.edited('mine');
    let release;
    doc.queue(() => new Promise((resolve) => { release = resolve; }));
    const saving = doc.saveAs('/docs/new.md');
    await until(() => release && calls(platform, 'stat_document').length === 1, 'target checked');
    platform.writeFile('/docs/new.md', 'theirs');
    release();
    await expect(saving).rejects.toMatchObject({ code: 'conflict' });
    expect(platform.file('/docs/new.md').text).toBe('theirs');
  });

  it('#9 closing a tab keeps the tab the user went to meanwhile', async () => {
    const { platform, workbench } = await setup();
    const a = await openFile(workbench, '/docs/a.md');
    await openFile(workbench, '/docs/b.md', { newTab: true });
    const c = workbench.newTab();
    workbench.select(a);
    a.doc.edited('edited');
    platform.hold('write_document');
    const closing = workbench.closeTab(a);
    await until(() => calls(platform, 'write_document').length === 1, 'save starts');
    workbench.select(c);
    platform.resume('write_document');
    expect(await closing).toBe(true);
    expect(workbench.tab).toBe(c);
  });

  it('#11 a pasted tab being closed is not replaced by the next paste', async () => {
    const { workbench } = await setup();
    const first = workbench.showPasted('one');
    first.doc.hold();
    const second = workbench.showPasted('two');
    expect(workbench.tabs).toContain(first);
    expect(workbench.tabs).toContain(second);
  });

  it('#12 a close whose recovery delete fails leaves the file owned and watched', async () => {
    const { platform, workbench } = await setup();
    const tab = await openFile(workbench, '/docs/a.md');
    tab.doc.edited('edited');
    await tab.doc.idle();
    platform.failNext('delete_recovery', 'permission-denied');
    await expect(tab.doc.save()).rejects.toMatchObject({ code: 'permission-denied' });
    platform.failNext('delete_recovery', 'permission-denied');
    await expect(workbench.closeTab(tab)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(workbench.tabs).toContain(tab);
    expect(platform.owner('/docs/a.md')).toMatchObject({ state: 'owned', windowLabel: platform.windowLabel });
    expect(calls(platform, 'unwatch')).toHaveLength(0);
  });

  it('#13 a draft kept in Recovered at window close is not recovered again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { platform, workbench } = await setup();
    const { doc } = workbench.newNote();
    doc.edited('a');
    await doc.idle();
    doc.edited('ab');
    platform.hold('preserve_draft');
    const closing = platform.requestClose();
    await until(() => calls(platform, 'preserve_draft').length === 1, 'preserve starts');
    vi.advanceTimersByTime(RECOVERY_MAX);
    platform.resume('preserve_draft');
    expect((await closing).ok).toBe(true);
    await doc.idle();
    expect(platform.recovery(doc.docId)).toBeNull();
  });

  it('#16 the start\'s own path opens before one handed over during restore', async () => {
    const platform = createMemoryPlatform({ files: { '/docs/a.md': 'alpha', '/docs/b.md': 'beta', '/docs/c.md': 'gamma' }, session: sessionWith('/docs/c.md') });
    platform.state.pendingOpens.push('/docs/a.md');
    platform.hold('read_document');
    const workbench = new Workbench(platform);
    const starting = workbench.init();
    await until(() => calls(platform, 'read_document').length === 1, 'restore reads');
    platform.emit('open-paths', { paths: ['/docs/b.md'] });
    platform.resume('read_document');
    await starting;
    await until(() => workbench.tabs.length === 3, 'all open');
    expect(workbench.tabs.map((tab) => tab.doc.path)).toEqual(['/docs/c.md', '/docs/a.md', '/docs/b.md']);
    expect(workbench.doc.path).toBe('/docs/b.md');
  });

  it('#17 a close waits for a file being opened from the window itself', async () => {
    const { platform, workbench } = await setup();
    platform.hold('read_document');
    const opening = workbench.openPath('/docs/b.md');
    await until(() => calls(platform, 'read_document').length === 1, 'open reads');
    const closing = platform.requestClose();
    await until(() => workbench.frozen, 'close under way');
    platform.resume('read_document');
    await opening;
    expect((await closing).snapshot.panes[0].tabs.map((tab) => tab.path)).toContain('/docs/b.md');
    expect(workbench.tabs.find((tab) => tab.doc.path === '/docs/b.md').doc.frozen).toBe(true);
  });

  it('#18 one path that cannot be claimed does not stop the rest of a drop', async () => {
    const { platform, workbench } = await setup();
    platform.failNext('claim_open', 'permission-denied', { message: 'denied' });
    await workbench.openPaths(['/docs/a.md', '/docs/b.md']);
    expect(workbench.tabs.map((tab) => tab.doc.path)).toContain('/docs/b.md');
    expect(workbench.message.text).toContain('a.md');
  });

  it('#19 a change to a file whose tab is still being restored reaches the tab', async () => {
    const platform = createMemoryPlatform({ files: { '/docs/a.md': 'alpha' }, session: sessionWith('/docs/a.md') });
    platform.hold('commit_open');
    const workbench = new Workbench(platform);
    const starting = workbench.init();
    await until(() => calls(platform, 'commit_open').length === 1, 'restore commits');
    platform.writeFile('/docs/a.md', 'changed');
    platform.emit('file-changed', { path: '/docs/a.md', baseline: await platform.invoke('stat_document', { path: '/docs/a.md' }) });
    platform.resume('commit_open');
    await starting;
    await until(() => workbench.doc.text === 'changed', 'outside change applied');
  });
});

describe('code review round 4', () => {
  const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

  it('r4 #1 typing while Save As looks at the target goes to the new file, not the old one', async () => {
    fakeTimers();
    const { platform, workbench } = await setup();
    const { doc } = await openFile(workbench, '/docs/a.md');
    platform.hold('stat_document');
    const saving = doc.saveAs('/docs/new.md');
    await until(() => calls(platform, 'stat_document').length === 1, 'target checked');
    doc.edited('typed');
    vi.advanceTimersByTime(AUTOSAVE_DELAY);
    await settle();
    platform.resume('stat_document');
    await saving;
    await doc.idle();
    expect(platform.file('/docs/a.md').text).toBe('alpha\n');
    expect(platform.file('/docs/new.md').text).toBe('typed');
  });

  async function closingDraftBesideDirtyFile() {
    const context = await setup();
    const { platform, workbench } = context;
    const file = await openFile(workbench, '/docs/a.md');
    const draft = workbench.newTab();
    draft.doc.edited('thrown away');
    await draft.doc.idle();
    platform.ask3 = vi.fn(async () => 'no');
    platform.hold('delete_recovery');
    const closing = workbench.closeTab(draft);
    await until(() => calls(platform, 'delete_recovery').length === 1, 'discard starts');
    workbench.select(file);
    file.doc.edited('edited');
    return { ...context, closing };
  }

  it('r4 #2 a window close waits for a tab being closed and does not keep its discarded draft', async () => {
    const { platform, closing } = await closingDraftBesideDirtyFile();
    const reply = platform.requestClose();
    await settle();
    platform.resume('delete_recovery');
    expect(await closing).toBe(true);
    expect((await reply).snapshot.panes[0].tabs.map((tab) => tab.path)).toEqual(['/docs/a.md']);
    expect(calls(platform, 'preserve_draft')).toHaveLength(0);
  });

  it('r4 #2 a quit waits for a tab being closed and asks about it only once', async () => {
    const { platform, closing } = await closingDraftBesideDirtyFile();
    await platform.invoke('request_quit');
    await settle();
    platform.resume('delete_recovery');
    expect(await closing).toBe(true);
    await until(() => platform.state.quit, 'quit');
    expect(platform.ask3).toHaveBeenCalledTimes(1);
  });

  it('r4 #3 a draft that could not be kept goes on being recorded', async () => {
    fakeTimers();
    const { platform, workbench } = await setup();
    const { doc } = workbench.newNote();
    doc.edited('one');
    await doc.idle();
    doc.edited('two');
    platform.failNext('preserve_draft', 'permission-denied');
    expect((await platform.requestClose()).ok).toBe(false);
    await until(() => !workbench.frozen, 'window works again');
    vi.advanceTimersByTime(RECOVERY_MAX);
    await doc.idle();
    expect(platform.recovery(doc.docId).text).toBe('two');
  });

  it('r4 #3 a draft whose discard failed goes on being recorded', async () => {
    fakeTimers();
    const { platform, workbench } = await setup();
    const tab = workbench.newNote();
    tab.doc.edited('one');
    await tab.doc.idle();
    tab.doc.edited('two');
    platform.ask3 = async () => 'no';
    platform.failNext('delete_recovery', 'permission-denied');
    await expect(workbench.closeTab(tab)).rejects.toMatchObject({ code: 'permission-denied' });
    vi.advanceTimersByTime(RECOVERY_MAX);
    await tab.doc.idle();
    expect(platform.recovery(tab.doc.docId).text).toBe('two');
  });

  it('r4 #4 the end of a failed close does not unfreeze the quit that follows it', async () => {
    const { platform, workbench } = await setup();
    const { doc } = await openFile(workbench, '/docs/a.md');
    doc.edited('edited');
    platform.failNext('write_document', 'io');
    platform.hold('lifecycle_reply');
    const closing = platform.requestClose();
    await until(() => calls(platform, 'lifecycle_reply').length === 1, 'close answers');
    const quitting = platform.lifecycle('quit-prepare');
    await settle();
    platform.resume('lifecycle_reply');
    expect((await closing).ok).toBe(false);
    expect((await quitting).ok).toBe(true);
    await settle();
    expect(workbench.frozen).toBe(true);
  });

  it('r4 #5 closing again after the record could not be deleted leaves no old draft behind', async () => {
    const { platform, workbench } = await setup();
    const { doc } = workbench.newNote();
    doc.edited('draft');
    await doc.idle();
    platform.failNext('delete_recovery', 'permission-denied');
    expect((await platform.requestClose()).ok).toBe(false);
    await until(() => !workbench.frozen, 'window works again');
    expect((await platform.requestClose()).ok).toBe(true);
    expect(platform.recovery(doc.docId)).toBeNull();
  });

  it('r4 #6 typing while "keep mine" writes is autosaved afterwards', async () => {
    fakeTimers();
    const { platform, workbench } = await setup();
    const { doc } = await openFile(workbench, '/docs/a.md');
    doc.edited('mine');
    platform.writeFile('/docs/a.md', 'theirs');
    expect(await doc.save()).toBe('conflict');
    platform.hold('write_document');
    const overwriting = doc.overwrite();
    await until(() => calls(platform, 'write_document').length === 2, 'overwrite starts');
    doc.edited('mine and more');
    platform.resume('write_document');
    await overwriting;
    vi.advanceTimersByTime(AUTOSAVE_DELAY);
    await doc.idle();
    expect(platform.file('/docs/a.md').text).toBe('mine and more');
  });

  it('r4 #7 opening a file whose tab is being closed opens it again', async () => {
    const { platform, workbench } = await setup();
    const tab = await openFile(workbench, '/docs/a.md');
    tab.doc.edited('edited');
    platform.hold('write_document');
    const closing = workbench.closeTab(tab);
    await until(() => calls(platform, 'write_document').length === 1, 'save starts');
    const opening = workbench.openPath('/docs/a.md');
    await settle();
    platform.resume('write_document');
    expect(await closing).toBe(true);
    await opening;
    expect(workbench.tabs.includes(tab)).toBe(false);
    expect([workbench.doc.path, workbench.doc.text]).toEqual(['/docs/a.md', 'edited']);
  });

  it('r4 #11 saving an untouched file that was deleted offers to write it again', async () => {
    const { platform, workbench } = await setup();
    const tab = await openFile(workbench, '/docs/a.md');
    platform.externalDelete('/docs/a.md');
    await settle();
    expect(await workbench.save(tab)).toBe(false);
    expect(tab.doc.conflict).toEqual({ disk: null });
    await tab.doc.overwrite();
    expect(platform.file('/docs/a.md').text).toBe('alpha\n');
    expect(await tab.doc.save()).toBe('skipped');
  });
});
