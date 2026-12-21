import { describe, it, expect, vi, afterEach } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { createEditor, editorExtensions, serializeState, restoreState } from '../../src/editor.js';
import { AUTOSAVE_DELAY } from '../../src/lib/document.svelte.js';
import { Prefs } from '../../src/lib/prefs.svelte.js';
import { reusable } from '../../src/lib/workbench.svelte.js';
import { setup, openFile, until, settle, calls } from './helpers.js';

afterEach(() => { vi.useRealTimers(); });

describe('S2 preferences revisions', () => {
  it('S2 keeps rev 5 when rev 4 arrives after it', async () => {
    const { platform, workbench } = await setup();
    platform.emit('prefs-changed', { rev: 5, values: { theme: 'dark' } });
    platform.emit('prefs-changed', { rev: 4, values: { theme: 'light' } });
    expect(workbench.prefs.rev).toBe(5);
    expect(workbench.prefs.values.theme).toBe('dark');
  });

  it('S2 an update answered with an older revision does not undo a newer broadcast', async () => {
    const prefs = new Prefs({ invoke: async () => ({ rev: 2, values: { fontSize: 18 } }) });
    prefs.apply({ rev: 1, values: {} });
    const pending = prefs.update({ fontSize: 18 });
    prefs.apply({ rev: 3, values: { fontSize: 20 } });
    await pending;
    expect(prefs.values.fontSize).toBe(20);
  });
});

describe('document chain', () => {
  it('D1 typing during a save leaves the document dirty and the next save writes the new text', async () => {
    const { platform, workbench } = await setup();
    const { doc } = await openFile(workbench, '/docs/a.md');
    doc.edited('first');
    platform.hold('write_document');
    const saving = doc.save();
    await until(() => calls(platform, 'write_document').length === 1, 'write starts');
    doc.edited('second');
    platform.resume('write_document');
    expect(await saving).toBe('saved');
    expect(platform.file('/docs/a.md').text).toBe('first');
    expect(doc.dirty).toBe(true);
    expect(await doc.save()).toBe('saved');
    expect(platform.file('/docs/a.md').text).toBe('second');
    expect(doc.dirty).toBe(false);
  });

  it('D2 an autosave during Save As A→B writes to B and never to A', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { platform, workbench } = await setup();
    const { doc } = await openFile(workbench, '/docs/a.md');
    doc.edited('draft');
    platform.hold('save_as');
    const savingAs = doc.saveAs('/docs/new.md');
    await until(() => calls(platform, 'save_as').length === 1, 'save as starts');
    doc.edited('draft and more');
    vi.advanceTimersByTime(AUTOSAVE_DELAY);
    await settle();
    platform.resume('save_as');
    await savingAs;
    await doc.idle();
    expect(platform.file('/docs/a.md').text).toBe('alpha\n');
    expect(platform.file('/docs/new.md').text).toBe('draft and more');
    expect(calls(platform, 'write_document').every((call) => call.args.path === '/docs/new.md')).toBe(true);
    expect(calls(platform, 'write_document')).toHaveLength(1);
    expect(doc.dirty).toBe(false);
  });

  it('D3 an autosave queued but not started is dropped by "discard and reload"', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { platform, workbench } = await setup();
    const { doc } = await openFile(workbench, '/docs/a.md');
    platform.hold('write_recovery');
    doc.edited('unwanted');
    await until(() => calls(platform, 'write_recovery').length === 1, 'recovery write starts');
    vi.advanceTimersByTime(AUTOSAVE_DELAY);
    await settle();
    const reloading = doc.reload();
    platform.resume('write_recovery');
    await reloading;
    await doc.idle();
    expect(calls(platform, 'write_document')).toHaveLength(0);
    expect(platform.file('/docs/a.md').text).toBe('alpha\n');
    expect(doc.text).toBe('alpha\n');
    expect(doc.dirty).toBe(false);
    expect(platform.recovery(doc.docId)).toBeNull();
  });

  it('D5 a conflict stops autosave and keeps the edits', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { platform, workbench } = await setup();
    const { doc } = await openFile(workbench, '/docs/a.md');
    doc.edited('mine');
    platform.externalWrite('/docs/a.md', 'theirs');
    vi.advanceTimersByTime(AUTOSAVE_DELAY);
    await doc.idle();
    expect(doc.conflict).not.toBeNull();
    expect(doc.conflict.disk).toEqual(await platform.invoke('stat_document', { path: '/docs/a.md' }));
    doc.edited('mine, still typing');
    vi.advanceTimersByTime(AUTOSAVE_DELAY * 3);
    await doc.idle();
    expect(calls(platform, 'write_document')).toHaveLength(1);
    expect(platform.file('/docs/a.md').text).toBe('theirs');
    expect(doc.text).toBe('mine, still typing');
    expect(doc.dirty).toBe(true);
    expect(await doc.overwrite()).toBe('saved');
    expect(platform.file('/docs/a.md').text).toBe('mine, still typing');
    expect(doc.conflict).toBeNull();
  });
});

describe('file deleted by another program', () => {
  it('keeps the text and turns the next save into a conflict instead of throwing', async () => {
    const { platform, workbench } = await setup();
    const { doc } = await openFile(workbench, '/docs/a.md');
    const notified = vi.spyOn(workbench, 'notify');
    platform.externalDelete('/docs/a.md');
    await doc.idle();
    await settle();
    expect(notified).not.toHaveBeenCalled();
    expect(doc.text).toBe('alpha\n');
    doc.edited('mine');
    await doc.save();
    expect(doc.conflict).not.toBeNull();
    expect(doc.conflict.disk).toBeNull();
    expect(doc.dirty).toBe(true);
  });
});

describe('editor transactions', () => {
  function mountEditor() {
    const parent = document.createElement('div');
    document.body.append(parent);
    return createEditor(parent, { onChange: (owner, update) => owner.edited(update.state.doc.toString()) });
  }

  it('D4 moving the cursor and switching modes do not change the version', async () => {
    const { platform, workbench } = await setup();
    const { doc } = await openFile(workbench, '/docs/a.md');
    const editor = mountEditor();
    editor.restore(editor.createState(doc.text, doc, 'edit'), 'edit');
    editor.view.dispatch({ selection: EditorSelection.cursor(3) });
    editor.setMode('source');
    editor.setMode('edit');
    editor.setLocked(true);
    editor.setLocked(false);
    await doc.idle();
    expect(doc.version).toBe(0);
    expect(doc.dirty).toBe(false);
    expect(calls(platform, 'write_recovery')).toHaveLength(0);
    editor.view.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(doc.version).toBe(1);
    expect(doc.text).toBe('xalpha\n');
    await doc.idle();
    expect(calls(platform, 'write_recovery')).toHaveLength(1);
  });

  it('D6 a state serialized with its history still undoes the earlier edit', () => {
    const owner = { edited: vi.fn() };
    const options = { owner, mode: 'edit', onChange: (o, update) => o.edited(update.state.doc.toString()) };
    const source = new EditorView({ parent: document.body, state: EditorState.create({ doc: 'one', extensions: editorExtensions(options) }) });
    source.dispatch({ changes: { from: 3, insert: ' two' } });
    expect(owner.edited).toHaveBeenCalledWith('one two');
    const moved = restoreState(JSON.parse(JSON.stringify(serializeState(source.state))), options);
    expect(moved.doc.toString()).toBe('one two');
    const target = new EditorView({ parent: document.body, state: moved });
    expect(undo(target)).toBe(true);
    expect(target.state.doc.toString()).toBe('one');
  });
});

describe('reusable tabs', () => {
  it('D8 welcome, blank and untouched notes are reusable; pasted, edited and files are not', async () => {
    const { workbench } = await setup();
    const make = (origin, text = 'x') => workbench.makeTab({ origin, text });
    expect(reusable(make('welcome'))).toBe(true);
    expect(reusable(make('blank', ''))).toBe(true);
    expect(reusable(make('note'))).toBe(true);
    expect(reusable(make('pasted'))).toBe(false);
    const edited = make('note');
    edited.doc.edited('changed');
    expect(reusable(edited)).toBe(false);
    const file = await openFile(workbench, '/docs/a.md');
    expect(reusable(file)).toBe(false);
  });

  it('D8 opening a file takes over the welcome tab but not a pasted one', async () => {
    const { workbench } = await setup();
    expect(workbench.pane.tabs).toHaveLength(1);
    await openFile(workbench, '/docs/a.md');
    expect(workbench.pane.tabs).toHaveLength(1);
    workbench.showPasted('# pasted');
    await openFile(workbench, '/docs/b.md');
    expect(workbench.pane.tabs.map((tab) => tab.doc.origin)).toEqual(['file', 'pasted', 'file']);
  });
});

describe('closing tabs and panes', () => {
  it('D9 closing a dirty file tab saves it; a dirty draft asks and cancel keeps it', async () => {
    const { platform, workbench } = await setup();
    const file = await openFile(workbench, '/docs/a.md');
    file.doc.edited('saved on close');
    workbench.newNote().doc.edited('draft');
    const draft = workbench.tab;
    platform.ask3 = vi.fn(async () => 'cancel');
    expect(await workbench.closeTab(draft)).toBe(false);
    expect(platform.ask3).toHaveBeenCalledTimes(1);
    expect(workbench.tabs).toContain(draft);

    expect(await workbench.closeTab(file)).toBe(true);
    expect(platform.file('/docs/a.md').text).toBe('saved on close');
    expect(platform.owner('/docs/a.md')).toBeNull();

    await draft.doc.idle();
    expect(platform.recovery(draft.doc.docId)).not.toBeNull();
    platform.ask3 = vi.fn(async () => 'no');
    expect(await workbench.closeTab(draft)).toBe(true);
    expect(platform.recovery(draft.doc.docId)).toBeNull();
    expect(workbench.tabs.map((tab) => tab.doc.origin)).toEqual(['welcome']);
  });

  it('D9 closing a pane moves its tabs into the other pane without closing documents', async () => {
    const { workbench } = await setup();
    const left = workbench.pane;
    const a = await openFile(workbench, '/docs/a.md');
    const { Pane } = await import('../../src/lib/workbench.svelte.js');
    const right = new Pane();
    const welcome = workbench.welcomeTab();
    const note = workbench.makeTab({ origin: 'note', text: 'n' });
    note.doc.edited('kept');
    right.tabs.push(welcome, note);
    right.selected = note;
    workbench.panes = [left, right];
    workbench.closePane(right);
    expect(workbench.panes).toHaveLength(1);
    expect(workbench.pane.tabs).toEqual([a, note]);
    expect(workbench.pane.selected).toBe(note);
    expect(note.doc.dirty).toBe(true);
  });
});

describe('close window and quit', () => {
  it('D7 the last edit made just before close-window is saved', async () => {
    const { platform, workbench } = await setup();
    const { doc } = await openFile(workbench, '/docs/a.md');
    const parent = document.createElement('div');
    const editor = createEditor(parent, { onChange: (owner, update) => owner.edited(update.state.doc.toString()) });
    editor.restore(editor.createState(doc.text, doc, 'edit'), 'edit');
    platform.hold('write_recovery');
    editor.view.dispatch({ changes: { from: 0, insert: 'typed ' } });
    const closing = platform.requestClose();
    platform.resume('write_recovery');
    const answer = await closing;
    expect(answer.ok).toBe(true);
    expect(platform.file('/docs/a.md').text).toBe('typed alpha\n');
  });

  it('D7 an untitled draft goes to Recovered and recent files without asking', async () => {
    const { platform, workbench } = await setup();
    workbench.newNote().doc.edited('# Plan\n\nunsaved');
    platform.ask3 = vi.fn();
    const answer = await platform.requestClose();
    expect(answer.ok).toBe(true);
    expect(platform.ask3).not.toHaveBeenCalled();
    const recovered = platform.files().find((path) => path.startsWith('/memory/Recovered/Plan '));
    expect(platform.file(recovered).text).toBe('# Plan\n\nunsaved');
    expect(workbench.recent.files[0]).toBe(recovered);
    expect(platform.recoveryRecords()).toHaveLength(0);
  });

  it('D7 a failed save keeps the window open and unfrozen', async () => {
    const { platform, workbench } = await setup();
    const { doc } = await openFile(workbench, '/docs/a.md');
    doc.edited('x');
    platform.failNext('write_document', 'permission-denied');
    const answer = await platform.requestClose();
    expect(answer.ok).toBe(false);
    expect(workbench.tab).toBe(workbench.tabs.find((tab) => tab.doc === doc));
    expect(platform.state.closed).toBe(false);
    await settle();
    expect(workbench.frozen).toBe(false);
  });

  it('D10 "Don\'t save" is only pending: abort keeps it dirty, commit deletes the record, selection returns', async () => {
    const { platform, workbench } = await setup();
    const draft = workbench.newNote();
    draft.doc.edited('draft');
    const file = await openFile(workbench, '/docs/b.md');
    workbench.select(file);
    await draft.doc.idle();
    platform.ask3 = vi.fn(async () => 'no');

    const prepared = await platform.lifecycle('quit-prepare');
    expect(prepared.ok).toBe(true);
    expect(Object.keys(prepared).sort()).toEqual(['ok', 'seq', 'snapshot']);
    expect(workbench.frozen).toBe(true);
    expect(workbench.tab).toBe(file);
    platform.abort('quit-abort');
    await settle();
    expect(workbench.frozen).toBe(false);
    expect(draft.doc.dirty).toBe(true);
    expect(platform.recovery(draft.doc.docId)).not.toBeNull();
    expect(workbench.tab).toBe(file);

    await platform.invoke('request_quit');
    await until(() => platform.state.quit, 'quit');
    expect(platform.recovery(draft.doc.docId)).toBeNull();
    expect(workbench.tab).toBe(file);
    expect(platform.session().snapshot.panes[0].selected).toBe(file.tabId);
  });

  it('D10 cancel answers cancelled and puts the window back', async () => {
    const { platform, workbench } = await setup();
    const draft = workbench.newNote();
    draft.doc.edited('draft');
    workbench.newTab();
    const selected = workbench.tab;
    platform.ask3 = vi.fn(async () => 'cancel');
    await platform.invoke('request_quit');
    await until(() => platform.state.replies.length === 1, 'reply');
    await settle();
    expect(platform.state.replies[0]).toMatchObject({ ok: false });
    expect(platform.state.quit).toBe(false);
    expect(workbench.frozen).toBe(false);
    expect(workbench.tab).toBe(selected);
    expect(draft.doc.dirty).toBe(true);
  });
});

describe('session and hand-over', () => {
  it('G5 paths given at start and handed over later open in this window', async () => {
    const { createMemoryPlatform } = await import('../../src/platform/memory.js');
    const { Workbench } = await import('../../src/lib/workbench.svelte.js');
    const platform = createMemoryPlatform({ files: { '/docs/a.md': 'alpha', '/docs/b.md': 'beta' } });
    platform.state.pendingOpens.push('/docs/a.md');
    const workbench = new Workbench(platform);
    await workbench.init();
    expect(workbench.tab.doc.path).toBe('/docs/a.md');
    platform.emit('open-paths', { paths: ['/docs/b.md'] });
    await until(() => workbench.tab.doc.path === '/docs/b.md', 'open-paths');
    expect(platform.owner('/docs/b.md')).toMatchObject({ state: 'owned', windowLabel: platform.windowLabel });
  });

  it('G11 close-abort unfreezes the window and shows the message', async () => {
    const { platform, workbench } = await setup();
    expect((await platform.requestClose()).ok).toBe(true);
    expect(workbench.frozen).toBe(true);
    platform.abort('close-abort', { message: 'disk full' });
    await settle();
    expect(workbench.frozen).toBe(false);
    expect(workbench.message.text).toContain('disk full');
  });

  it('B2 a session tab with a restore-to-path record opens once, with the recovered text, dirty', async () => {
    const { createMemoryPlatform } = await import('../../src/platform/memory.js');
    const { Workbench } = await import('../../src/lib/workbench.svelte.js');
    const disk = createMemoryPlatform({ files: { '/docs/a.md': 'alpha' } });
    const baseline = await disk.invoke('stat_document', { path: '/docs/a.md' });
    const record = { docId: 'd-1', tabId: 't-1', windowLabel: 'doc-memory', path: '/docs/a.md', origin: 'file', kind: 'markdown',
      baselineHash: baseline.hash, savingAs: null, text: 'alpha, edited', version: 7, time: 1 };
    const session = { panes: [{ tabs: [{ tabId: 't-1', path: '/docs/a.md', link: null, origin: 'file', mode: 'source', scroll: 0 }], selected: 't-1' }], focusedPane: 0, workspace: null };
    const platform = createMemoryPlatform({ files: { '/docs/a.md': 'alpha' }, session, recovery: [record] });
    const workbench = new Workbench(platform);
    await workbench.init();
    expect(workbench.tabs).toHaveLength(1);
    expect(workbench.doc).toMatchObject({ path: '/docs/a.md', text: 'alpha, edited', docId: 'd-1' });
    expect(workbench.doc.dirty).toBe(true);
    expect(workbench.tab.mode).toBe('source');
    expect(await workbench.doc.save()).toBe('saved');
    expect(platform.recovery('d-1')).toBeNull();
  });
});
