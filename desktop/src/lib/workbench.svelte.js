// The window's layout: panes of tabs, one document per tab (contract.md §4, §5, §8).
// Phase 0 shows a single pane, but the layout is already a list of panes.

import { SvelteSet } from 'svelte/reactivity';
import { Document } from './document.svelte.js';
import { Prefs, Recent } from './prefs.svelte.js';
import { t, currentLanguage } from '../i18n.svelte.js';
import { welcome } from '../welcome.js';
import { allowedMode, extensionOf, fileName } from './fileTypes.js';

export class Tab {
  mode = $state('read');
  remote = $state(false);
  outline = $state.raw([]);
  blocked = $state(0);
  collapsed = new SvelteSet();
  lastEditMode = 'edit';
  readerScroll = 0;
  /** A log keeps showing its newest lines while the reader stays at the end, like `tail -f`. */
  followsEnd = true;
  /** The editor state while the tab is not on screen (it keeps the undo history). */
  editorState = null;
  /** The document position at the top of the editor while the tab is not on screen. */
  editorScroll = 0;

  constructor(doc, { mode = 'read', remote = false, scroll = 0 } = {}) {
    this.doc = doc;
    this.mode = mode;
    this.fitMode();
    this.remote = remote;
    this.readerScroll = scroll;
  }

  get tabId() { return this.doc.tabId; }

  /** Keeps to the modes the document's kind has. */
  fitMode() {
    this.mode = allowedMode(this.doc.kind, this.mode);
    if (this.mode === 'edit' || this.mode === 'source') this.lastEditMode = this.mode;
    else if (this.doc.kind !== 'markdown') this.lastEditMode = 'source';
  }
}

export class Pane {
  tabs = $state([]);
  selected = $state(null);
  id = crypto.randomUUID();
}

const stem = (path) => fileName(path).replace(/(?<=.)\.[^.]+$/, '');

export function titleOf(doc) {
  if (doc.path) return stem(doc.path);
  if (doc.recoveredFrom) return `${stem(doc.recoveredFrom)} (${t('Copia recuperada')})`;
  if (doc.origin === 'note') return t('Nueva nota');
  if (doc.origin === 'pasted') return t('Texto pegado');
  if (doc.origin === 'blank') return t('Nueva pestaña');
  return t('Bienvenido');
}

/** A tab that only shows the welcome page, a blank page or an untouched note can take the next document. */
export function reusable(tab) {
  const { doc } = tab;
  return !doc.dirty && !doc.frozen && (doc.origin === 'welcome' || doc.origin === 'blank' || doc.origin === 'note');
}

/** The file name offered by Save As and used for recovered drafts. */
export function suggestedName(doc) {
  if (doc.path) return titleOf(doc);
  const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m.exec(doc.text)?.[1].replace(/[\\/:*?"<>|]/g, '').slice(0, 60).trim();
  return heading || t('Sin título');
}

/** The extension Save As offers: Markdown for notes, and a file keeps its own (maybe none). */
function saveExtension(doc) {
  if (doc.kind === 'markdown') return 'md';
  return extensionOf(doc.path ?? doc.recoveredFrom ?? '.txt');
}

function openError(path, error) {
  const name = path.split(/[\\/]/).pop();
  const reason = error?.code === 'too-large' ? t('Elige un archivo de texto UTF-8 de hasta 5 MB.')
    : error?.code === 'not-text' ? t('El archivo no es texto.')
      : error?.message ?? String(error);
  return `${t('No se pudo abrir')} ${name}. ${reason}`;
}

export class Workbench {
  panes = $state([]);
  focusedPane = $state(0);
  workspace = $state(null);
  workspaceTree = $state.raw([]);
  frozen = $state(false);
  ready = $state(false);
  message = $state(null);
  /** The on-screen view of the focused pane (editor and reader); absent in model tests. */
  view = null;
  seq = 0;
  /** Untitled documents answered "Don't save" during a quit that may still be called off. */
  pendingDiscards = new Set();
  #quitSelection = null;
  /** Settles when the tabs are restored; lifecycle events and opens wait for it, in arrival order. */
  #started;
  #start;
  /** Opens (hand-over, drop, start) run one after another; close and quit wait for them. */
  #opens = Promise.resolve();
  /** Closing, reloading or saving a tab elsewhere, from the question to the last step. */
  #operations = new Set();
  /** Close and quit events are handled one at a time, each to its end. */
  #lifecycle = Promise.resolve();

  constructor(platform) {
    this.platform = platform;
    this.windowLabel = platform.windowLabel;
    this.prefs = new Prefs(platform);
    this.recent = new Recent();
    this.panes = [new Pane()];
    this.#started = new Promise((resolve) => { this.#start = resolve; });
  }

  invoke(cmd, args) { return this.platform.invoke(cmd, args); }

  notify = (error) => {
    const text = typeof error === 'string' ? error : `${error?.message ?? error}`;
    this.message = { text, id: (this.message?.id ?? 0) + 1 };
  };

  /** Entry point for user actions: a failure becomes a visible message. */
  act(promise) { promise.catch(this.notify); }

  get pane() { return this.panes[this.focusedPane]; }
  get tab() { return this.pane.selected; }
  get doc() { return this.pane.selected?.doc; }
  get tabs() { return this.panes.flatMap((pane) => pane.tabs); }

  paneOf(tab) { return this.panes.find((pane) => pane.tabs.includes(tab)); }

  makeTab({ mode, remote, scroll, ...fields }) {
    const doc = new Document({
      platform: this.platform, windowLabel: this.windowLabel, notify: this.notify,
      onReplace: (replaced) => this.view?.documentReplaced(this.tabs.find((tab) => tab.doc === replaced)),
      ...fields,
    });
    // A file that finishes opening while the window closes is frozen with the rest.
    if (this.frozen) doc.freeze();
    return new Tab(doc, { mode, remote: remote ?? this.prefs.values.remote, scroll });
  }

  welcomeTab() { return this.makeTab({ origin: 'welcome', text: welcome[currentLanguage()] }); }

  select(tab) {
    const pane = this.paneOf(tab);
    pane.selected = tab;
    this.focusedPane = this.panes.indexOf(pane);
    this.reportLayout();
  }

  /** Shows a tab in the focused pane, in place of a reusable one unless a new tab is asked for. */
  place(tab, { newTab = false } = {}) {
    const pane = this.pane;
    const current = pane.selected;
    if (!newTab && current && reusable(current)) {
      pane.tabs[pane.tabs.indexOf(current)] = tab;
      this.act(current.doc.close());
    } else {
      pane.tabs.push(tab);
    }
    pane.selected = tab;
    this.reportLayout();
    return tab;
  }

  newTab() { return this.place(this.welcomeTab(), { newTab: true }); }

  newNote() { return this.place(this.makeTab({ origin: 'note', text: `# ${t('Nueva nota')}\n\n`, mode: 'edit' })); }

  showPasted(text) {
    const current = this.tab;
    if (current.doc.origin === 'pasted' && !current.doc.dirty && !current.doc.frozen) {
      const tab = this.makeTab({ origin: 'pasted', text });
      this.pane.tabs[this.pane.tabs.indexOf(current)] = tab;
      this.pane.selected = tab;
      this.act(current.doc.close());
      this.reportLayout();
      return tab;
    }
    return this.place(this.makeTab({ origin: 'pasted', text }));
  }

  cycleTab(delta) {
    const { tabs, selected } = this.pane;
    if (tabs.length < 2) return;
    this.select(tabs[(tabs.indexOf(selected) + delta + tabs.length) % tabs.length]);
  }

  /**
   * Claims and reads a file. Resolves to the fields of its document, or null when it is already
   * open (that tab is shown instead) or cannot be opened (the user is told).
   */
  async #load(path, tabId) {
    const requestId = crypto.randomUUID();
    const claim = await this.invoke('claim_open', { path, windowLabel: this.windowLabel, tabId, requestId });
    if (claim.status === 'owned') {
      if (claim.windowLabel === this.windowLabel) {
        const tab = this.tabs.find((item) => item.tabId === claim.tabId);
        if (tab) this.select(tab);
      } else {
        await this.invoke('focus_window', { windowLabel: claim.windowLabel });
      }
      return null;
    }
    if (claim.status === 'busy') { this.notify(t('El archivo se está abriendo o guardando. Inténtalo de nuevo.')); return null; }
    let result;
    try {
      result = await this.invoke('read_document', { path });
    } catch (error) {
      await this.invoke('cancel_open', { key: claim.key, requestId });
      this.notify(openError(path, error));
      return null;
    }
    return { requestId, key: claim.key, result };
  }

  /** `remember: false` when restoring the session: reopening is not a new use of the file (macOS does the same). */
  async #install(path, loaded, { remember = true } = {}) {
    await this.invoke('commit_open', { key: loaded.key, requestId: loaded.requestId });
    await this.invoke('watch', { path, windowLabel: this.windowLabel });
    if (remember) await this.invoke('add_recent_file', { path });
  }

  /** Every open goes through one chain (see openPaths): close and quit wait for it. */
  openPath(path, options) {
    return this.#enqueueOpen(() => this.#openOne(path, options));
  }

  async #openOne(path, { newTab = false } = {}) {
    // A tab on its way out still owns its file; only what is left after that can be shown.
    await this.#operationsDone();
    if (await this.invoke('is_dir', { path })) { await this.setWorkspace(path); return; }
    const existing = this.tabs.find((tab) => tab.doc.path === path);
    if (existing) { this.select(existing); return; }
    const tabId = crypto.randomUUID();
    const loaded = await this.#load(path, tabId);
    if (!loaded) return;
    const { text, lineEnding, baseline } = loaded.result;
    this.place(this.makeTab({ origin: 'file', text, path, key: loaded.key, baseline, lineEnding, tabId }), { newTab });
    await this.#install(path, loaded);
  }

  async save(tab = this.tab) {
    if (!tab.doc.path) return this.saveAs(tab);
    if (tab.doc.readOnly) return true;
    return (await tab.doc.save()) !== 'conflict';
  }

  /** Runs a whole tab operation; opens, closing the window and quitting wait for its end. */
  #operate(operation) {
    const run = operation();
    this.#operations.add(run);
    const done = () => this.#operations.delete(run);
    run.then(done, done);
    return run;
  }

  async #operationsDone() {
    while (this.#operations.size) await Promise.allSettled(this.#operations);
  }

  saveAs(tab = this.tab) { return this.#operate(() => this.#saveAs(tab)); }

  async #saveAs(tab) {
    const extension = saveExtension(tab.doc);
    const path = await this.platform.saveDialog(suggestedName(tab.doc) + (extension && `.${extension}`), extension);
    if (!path) return false;
    await tab.doc.saveAs(path);
    tab.fitMode();
    // Relative images now resolve against the new folder.
    if (tab === this.tab) this.view?.kindChanged();
    this.reportLayout();
    return true;
  }

  /** Ctrl+R (asks when there are edits), or "use the one on disk" in a conflict (`ask: false`). */
  reload(tab = this.tab, options) { return this.#operate(() => this.#reload(tab, options)); }

  async #reload(tab, { ask = true } = {}) {
    const { doc } = tab;
    // Frozen: another close or reload has it, or the window is closing.
    if (!doc.path || doc.frozen) return;
    // Held from the question on: an autosave must not write the edits it offers to throw away.
    doc.hold();
    try {
      if (ask && doc.dirty && !(await this.platform.confirm(t('¿Descartar tus cambios y volver a cargar el archivo?'), t('Volver a cargar'), t('Cancelar')))) return;
      await doc.reload();
    } finally {
      doc.release();
    }
  }

  /** Saves a file, or asks about untitled text. Resolves to false when the user cancels. */
  async confirmDiscard(tab) {
    const { doc } = tab;
    if (!doc.dirty) return true;
    if (!doc.path) {
      const answer = await this.platform.ask3(t('¿Guardar los cambios de “%s”?', titleOf(doc)), t('Si no los guardas, se perderán.'),
        { yes: t('Guardar…'), no: t('No guardar'), cancel: t('Cancelar') });
      if (answer === 'no') { await doc.discard(); return true; }
      if (answer !== 'yes' || !(await this.saveAs(tab))) return false;
    }
    // The document is frozen, so this saves the last of the text (or finds an autosave already did).
    await doc.save();
    return !doc.dirty;
  }

  /** Closes a tab after saving or asking. The last tab gives way to the welcome page. */
  closeTab(tab = this.tab) { return this.#operate(() => this.#closeTab(tab)); }

  async #closeTab(tab) {
    // Frozen: already closing, or the window is closing.
    if (tab.doc.frozen) return false;
    this.paneOf(tab).selected = tab;
    // From Ctrl+W on, the text is what gets saved or thrown away; nothing typed after it is lost.
    tab.doc.hold();
    let closed = false;
    try {
      if (!(await this.confirmDiscard(tab))) return false;
      await tab.doc.close();
      closed = true;
    } finally {
      if (!closed) tab.doc.release();
    }
    // Looked up again: the tab may have moved to the other pane meanwhile.
    const pane = this.paneOf(tab);
    const index = pane.tabs.indexOf(tab);
    pane.tabs.splice(index, 1);
    if (!pane.tabs.length) pane.tabs.push(this.welcomeTab());
    // The user may have gone to another tab while this one was saving; that choice stays.
    if (pane.selected === tab) pane.selected = pane.tabs[Math.min(index, pane.tabs.length - 1)];
    this.reportLayout();
    return true;
  }

  /** Closes a pane without closing its documents: its tabs join the other pane (macOS closePane). */
  closePane(pane) {
    const other = this.panes.find((item) => item !== pane);
    if (this.panes.length !== 2) return;
    const selected = pane.selected;
    const placeholder = (tab) => (tab.doc.origin === 'welcome' || tab.doc.origin === 'blank') && reusable(tab);
    const moving = pane.tabs.filter((tab) => !placeholder(tab));
    for (const tab of pane.tabs) if (!moving.includes(tab)) this.act(tab.doc.close());
    other.tabs.push(...moving);
    if (other.tabs.length > 1 && placeholder(other.tabs[0])) {
      const [dropped] = other.tabs.splice(0, 1);
      if (other.selected === dropped) other.selected = other.tabs[0];
      this.act(dropped.doc.close());
    }
    this.panes = this.panes.filter((item) => item !== pane);
    this.focusedPane = 0;
    other.selected = moving.includes(selected) ? selected : other.selected;
    this.reportLayout();
  }

  // ------------------------------------------------------------ working folder

  async setWorkspace(path) {
    this.workspace = path;
    this.workspaceTree = [];
    this.reportLayout();
    await this.refreshWorkspace();
  }

  async refreshWorkspace() {
    if (!this.workspace) return;
    try {
      this.workspaceTree = await this.invoke('list_markdown', { path: this.workspace });
    } catch (error) {
      this.workspace = null;
      this.workspaceTree = [];
      this.reportLayout();
      throw error;
    }
  }

  // ------------------------------------------------------------ session

  snapshot() {
    return {
      panes: this.panes.map((pane) => ({
        tabs: pane.tabs.map((tab) => ({ tabId: tab.tabId, path: tab.doc.path, link: null, origin: tab.doc.origin, mode: tab.mode, scroll: tab.readerScroll })),
        selected: pane.selected?.tabId ?? null,
      })),
      focusedPane: this.focusedPane,
      workspace: this.workspace,
    };
  }

  reportLayout() {
    if (!this.ready) return;
    this.act(this.invoke('report_layout', { windowLabel: this.windowLabel, seq: ++this.seq, snapshot: this.snapshot() }));
  }

  /** Recreates a tab from the session, preferring its recovery record. Null when there is nothing to show. */
  async #restoreTab(ref, entry) {
    const view = { mode: ref?.mode, scroll: ref?.scroll };
    if (entry) {
      const { record, disposition } = entry;
      const draft = { docId: record.docId, tabId: record.tabId, text: record.text, kind: record.kind, version: record.version, dirty: true, ...view };
      if (disposition === 'restore-untitled') return this.makeTab({ origin: record.origin, ...draft });
      if (disposition === 'restore-to-path') {
        const loaded = await this.#load(record.path, record.tabId);
        if (loaded) {
          const { lineEnding, baseline } = loaded.result;
          await this.#install(record.path, loaded, { remember: false });
          return this.makeTab({ origin: 'file', path: record.path, key: loaded.key, baseline, lineEnding, ...draft });
        }
      }
      return this.makeTab({ origin: 'note', recoveredFrom: record.path, ...draft });
    }
    if (ref.path) {
      const loaded = await this.#load(ref.path, ref.tabId);
      if (!loaded) return null;
      const { text, lineEnding, baseline } = loaded.result;
      await this.#install(ref.path, loaded, { remember: false });
      return this.makeTab({ origin: 'file', text, path: ref.path, key: loaded.key, baseline, lineEnding, tabId: ref.tabId, ...view });
    }
    if (ref.origin === 'welcome') return this.makeTab({ origin: 'welcome', text: welcome[currentLanguage()], tabId: ref.tabId, ...view });
    if (ref.origin === 'blank') return this.makeTab({ origin: 'blank', text: '', tabId: ref.tabId, ...view });
    if (ref.origin === 'note') return this.makeTab({ origin: 'note', text: `# ${t('Nueva nota')}\n\n`, tabId: ref.tabId, ...view });
    return null;
  }

  /**
   * One tab of the session. A tab that cannot come back (its folder is gone, say) is reported and
   * left out, and the rest of the window still opens; recovered text is kept as an untitled copy.
   */
  async #restoreOne(ref, entry) {
    try {
      return await this.#restoreTab(ref, entry);
    } catch (error) {
      this.notify(openError(entry?.record.path ?? ref.path ?? '', error));
      if (!entry) return null;
      const { record } = entry;
      return this.makeTab({ origin: 'note', recoveredFrom: record.path, docId: record.docId, tabId: record.tabId, text: record.text, kind: record.kind, version: record.version, dirty: true });
    }
  }

  /** Until the tabs are restored, events wait; then they run in the order they came. */
  #whenReady(handler) {
    return (event) => this.act(this.#started.then(() => handler(event)));
  }

  /** Window start (contract.md §4, §6): nothing takes input until this resolves. */
  async init() {
    await this.platform.listen('prefs-changed', (event) => this.prefs.apply(event.payload));
    await this.platform.listen('recent-changed', (event) => this.recent.apply(event.payload));
    await this.platform.listen('lifecycle', this.#whenReady((event) => this.onLifecycle(event.payload)));
    await this.platform.listen('close-abort', this.#whenReady((event) => this.onLifecycle({ kind: 'close-abort', ...event.payload })));
    await this.platform.listen('open-paths', (event) => this.act(this.openPaths(event.payload.paths)));
    // A change to a file whose tab is still being restored reaches it once the tab is in place.
    await this.platform.listen('file-changed', this.#whenReady((event) => {
      const tab = this.tabs.find((item) => item.doc.path === event.payload.path);
      return tab?.doc.externalChange(event.payload.baseline);
    }));
    const init = await this.invoke('get_window_init', { windowLabel: this.windowLabel });
    // The start's own paths come before anything handed over while the tabs are restored.
    const startOpens = this.openPaths(init.pendingOpens);
    this.prefs.apply(init.prefs);
    this.recent.apply(await this.invoke('get_recent_files'));

    const records = new Map(init.recovery.map((entry) => [entry.record.tabId, entry]));
    const panes = [];
    for (const saved of init.snapshot?.panes ?? []) {
      const pane = new Pane();
      for (const ref of saved.tabs) {
        const entry = records.get(ref.tabId);
        records.delete(ref.tabId);
        const tab = await this.#restoreOne(ref, entry);
        if (tab) pane.tabs.push(tab);
      }
      pane.selected = pane.tabs.find((tab) => tab.tabId === saved.selected) ?? pane.tabs[0] ?? null;
      if (pane.tabs.length) panes.push(pane);
    }
    if (!panes.length) panes.push(new Pane());
    for (const entry of records.values()) {
      const tab = await this.#restoreOne(null, entry);
      panes[0].tabs.push(tab);
      panes[0].selected ??= tab;
    }
    if (!panes[0].tabs.length) { const tab = this.welcomeTab(); panes[0].tabs.push(tab); panes[0].selected = tab; }
    this.panes = panes;
    this.focusedPane = Math.min(init.snapshot?.focusedPane ?? 0, panes.length - 1);
    if (init.snapshot?.workspace) {
      this.workspace = init.snapshot.workspace;
      this.act(this.refreshWorkspace());
    }
    this.ready = true;
    this.reportLayout();
    this.#start();
    await startOpens;
  }

  /**
   * Paths handed over at start, by a second instance, dropped, or kept while a quit was called
   * off. One that cannot be opened is reported and the others still open.
   */
  openPaths(paths) {
    return this.#enqueueOpen(async () => {
      for (const path of paths) {
        try {
          await this.#openOne(path);
        } catch (error) {
          this.notify(openError(path, error));
        }
      }
    });
  }

  /** Opens run one after another, once the tabs are restored. */
  #enqueueOpen(op) {
    const run = this.#opens.then(() => this.#started).then(op);
    // The chain only orders opens; each caller still receives its own failure through `run`.
    this.#opens = run.catch(() => {});
    return run;
  }

  // ------------------------------------------------------------ close and quit (contract.md §5)

  freeze() {
    this.frozen = true;
    for (const tab of this.tabs) tab.doc.freeze();
  }

  unfreeze() {
    this.frozen = false;
    for (const tab of this.tabs) tab.doc.unfreeze();
  }

  /** After a freeze: whatever was already under way has ended, and the tabs are the final ones. */
  async #idle() {
    let opens;
    do {
      opens = this.#opens;
      // An open under way becomes a tab, and a tab being closed goes (or stays) first.
      await opens;
      await this.#operationsDone();
      await Promise.all(this.tabs.map((tab) => tab.doc.idle()));
    } while (opens !== this.#opens);
  }

  #reply(id, reply) { return this.invoke('lifecycle_reply', { id, reply }); }

  /** One event at a time: the end of a failed close must not unfreeze the quit that came next. */
  onLifecycle(event) {
    const run = this.#lifecycle.then(() => this.#handleLifecycle(event));
    // The chain only orders the events; the caller still receives the failure through `run`.
    this.#lifecycle = run.catch(() => {});
    return run;
  }

  async #handleLifecycle({ kind, id, message }) {
    if (kind === 'close-window') return this.#closeWindow(id);
    if (kind === 'quit-prepare') return this.#quitPrepare(id);
    if (kind === 'quit-abort') return this.#quitAbort(message);
    if (kind === 'quit-commit') return this.#quitCommit(id);
    if (kind === 'close-abort') return this.#closeAbort(message);
    throw new Error(`Unknown lifecycle event: ${kind}`);
  }

  /** Title bar close: never asks. Files save, untitled text goes to Recovered. */
  async #closeWindow(id) {
    this.freeze();
    await this.#idle();
    const failed = [];
    let reason = null;
    for (const tab of this.tabs) {
      if (!tab.doc.dirty) continue;
      try {
        if (!(await tab.doc.preserve(suggestedName(tab.doc)))) failed.push(tab.tabId);
      } catch (error) {
        failed.push(tab.tabId);
        reason ??= error;
      }
    }
    const ok = failed.length === 0;
    await this.#reply(id, { ok, snapshot: this.snapshot(), seq: ++this.seq });
    if (!ok) {
      this.unfreeze();
      this.select(this.tabs.find((tab) => tab.tabId === failed[0]));
      this.notify(`${t('No se pudo cerrar la ventana')}${reason ? `: ${reason.message ?? reason}` : ''}`);
    }
  }

  /** The window closed its documents but the session could not be written: it stays open. */
  #closeAbort(message) {
    this.unfreeze();
    this.notify(`${t('No se pudo cerrar la ventana')}: ${message}`);
  }

  #restoreSelection() {
    const saved = this.#quitSelection;
    this.panes.forEach((pane, i) => { if (pane.tabs.includes(saved.selected[i])) pane.selected = saved.selected[i]; });
    this.focusedPane = saved.focusedPane;
  }

  /** Ctrl+Q or an update: every dirty document is saved or asked about; "Don't save" waits for the commit. */
  async #quitPrepare(id) {
    this.freeze();
    this.#quitSelection = { selected: this.panes.map((pane) => pane.selected), focusedPane: this.focusedPane };
    await this.#idle();
    let outcome = 'ok';
    let failedTab = null;
    for (const tab of this.tabs) {
      if (!tab.doc.dirty) continue;
      this.paneOf(tab).selected = tab;
      try {
        if (tab.doc.path) {
          if ((await tab.doc.save()) === 'conflict') { failedTab = tab; outcome = 'failed'; break; }
          continue;
        }
        const answer = await this.platform.ask3(t('¿Guardar los cambios de “%s”?', titleOf(tab.doc)), t('Si no los guardas, se perderán.'),
          { yes: t('Guardar…'), no: t('No guardar'), cancel: t('Cancelar') });
        if (answer === 'no') { this.pendingDiscards.add(tab.doc); continue; }
        if (answer === 'cancel' || !(await this.saveAs(tab))) { outcome = 'cancelled'; break; }
      } catch (error) {
        failedTab = tab;
        outcome = 'failed';
        this.notify(error);
        break;
      }
    }
    this.#restoreSelection();
    await this.#reply(id, { ok: outcome === 'ok', snapshot: this.snapshot(), seq: ++this.seq });
    if (outcome === 'ok') return;
    // The window that called the quit off goes back to work at once (Rust sends quit-abort only to
    // the windows before it). A file that could not be saved is left on screen.
    this.#quitAbort();
    if (failedTab) this.select(failedTab);
  }

  #quitAbort(message) {
    this.pendingDiscards.clear();
    if (this.#quitSelection) this.#restoreSelection();
    this.#quitSelection = null;
    this.unfreeze();
    if (message) this.notify(`${t('No se pudo salir')}: ${message}`);
  }

  async #quitCommit(id) {
    // All at once, so no draft's recovery timer fires while another draft is being deleted.
    const discards = [...this.pendingDiscards].map((doc) => doc.discard());
    this.pendingDiscards.clear();
    // The quit goes on regardless: a record left behind only brings the draft back next time.
    for (const result of await Promise.allSettled(discards)) if (result.status === 'rejected') console.error(result.reason);
    await this.#reply(id, { ok: true });
  }
}
