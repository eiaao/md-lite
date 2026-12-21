// Code review round 1 (windows-sync): each case failed before its fix.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { AUTOSAVE_DELAY, RECOVERY_IDLE, RECOVERY_MAX } from '../../src/lib/document.svelte.js';
import { createMemoryPlatform } from '../../src/platform/memory.js';
import { Workbench } from '../../src/lib/workbench.svelte.js';
import { linkedPath } from '../../src/lib/paths.js';
import { setup, openFile, until, settle, calls } from './helpers.js';

afterEach(() => { vi.useRealTimers(); });

const sessionWith = (...paths) => ({
  panes: [{ tabs: paths.map((path, i) => ({ tabId: `t-${i}`, path, link: null, origin: 'file', mode: 'read', scroll: 0 })), selected: 't-0' }],
  focusedPane: 0,
  workspace: null,
});

describe('reading the file while the user types', () => {
  it('#1 typing during "discard and reload" is kept', async () => {
    const { platform, workbench } = await setup();
    const { doc } = await openFile(workbench, '/docs/a.md');
    doc.edited('mine');
    platform.hold('read_document');
    const reloading = doc.reload();
    await until(() => calls(platform, 'read_document').length === 2, 'reload reads');
    doc.edited('typed after confirming');
    platform.resume('read_document');
    await reloading;
    expect(doc.text).toBe('typed after confirming');
    expect(doc.dirty).toBe(true);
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
  it('#2 typing while Ctrl+W saves reaches the disk before the tab goes', async () => {
    const { platform, workbench } = await setup();
    const tab = await openFile(workbench, '/docs/a.md');
    tab.doc.edited('first');
    platform.hold('write_document');
    const closing = workbench.closeTab(tab);
    await until(() => calls(platform, 'write_document').length === 1, 'save starts');
    tab.doc.edited('second');
    platform.resume('write_document');
    expect(await closing).toBe(true);
    expect(platform.file('/docs/a.md').text).toBe('second');
    expect(workbench.tabs).not.toContain(tab);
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
    expect(tab.doc.dirty).toBe(false);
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
  });
});
