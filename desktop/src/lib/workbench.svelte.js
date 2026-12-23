// The window's layout: panes of tabs, one document per tab (contract.md §4, §5, §8).
// A window shows one pane, or two side by side. Tabs move between panes and between windows.

import { SvelteSet } from 'svelte/reactivity';
import { Document } from './document.svelte.js';
import { Prefs, Recent } from './prefs.svelte.js';
import { t, currentLanguage } from '../i18n.svelte.js';
import { welcome } from '../welcome.js';
import { allowedMode, extensionOf, fileName, isImage, isOffice, kindOf } from './fileTypes.js';
import { print, toHTML, writePDF } from './paper.js';
import { dropTargetAt } from './drop.js';
import { Folder, folderName } from './folder.svelte.js';
import { LineChanges } from './lineChanges.svelte.js';
import { linkedPath } from './paths.js';
import { findNote, noteNames, noteOf, noteTitle } from './wiki.js';
import { linkIn, rawURL, webName, webTitle } from './web.js';
import { Updates } from './updates.svelte.js';
import { Run, runnableShell, scriptShell } from './run.svelte.js';
import changelog from '../../../CHANGELOG.md?raw';

/** How long the copy button shows that it worked. */
const COPIED = 1500;

export class Tab {
  mode = $state('read');
  remote = $state(false);
  outline = $state.raw([]);
  blocked = $state(0);
  /** For a moment after its text was copied. */
  copied = $state(false);
  copiedReset = null;
  collapsed = new SvelteSet();
  lastEditMode = 'edit';
  readerScroll = 0;
  /** A log keeps showing its newest lines while the reader stays at the end, like `tail -f`. */
  followsEnd = true;
  /** The editor state while the tab is not on screen (it keeps the undo history). */
  editorState = null;
  /** The same as it came from another window, until the tab is shown here. */
  savedEditor = null;
  /** The document position at the top of the editor while the tab is not on screen. */
  editorScroll = 0;
  /** What was being read when the tab left the screen, and the pane's width: the next may differ. */
  readingPlace = null;
  /** Where to go when the tab is on screen: `{ line, exact }`; `exact` is a line to look at, not where reading stopped. */
  goTo = null;
  /** What shows a file that is not text (Viewer.svelte), once it does: `{ zoom(steps), fit() }`; and what it says of the file. */
  viewer = $state.raw(null);
  viewed = $state('');
  /** The page of a PDF at the top. */
  viewedPage = 1;
  /** The last script or code block run from here (run.svelte.js), while its output is shown. */
  run = $state.raw(null);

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
    this.mode = allowedMode(this.doc.kind, this.mode, !!this.doc.link);
    if (this.mode === 'edit' || this.mode === 'source') this.lastEditMode = this.mode;
    else if (this.doc.kind !== 'markdown' || this.doc.link) this.lastEditMode = 'source';
  }
}

export class Pane {
  tabs = $state([]);
  selected = $state(null);
  id = crypto.randomUUID();
  /** The pane on screen (editor and reader); absent in model tests. */
  view = null;
  /** Whether the pane already had the focus when the pointer last went down in it. */
  wasFocused = false;
}

const stem = (path) => fileName(path).replace(/(?<=.)\.[^.]+$/, '');

export function titleOf(doc) {
  if (doc.path) return stem(doc.path);
  if (doc.link) return webTitle(doc.link);
  if (doc.recoveredFrom) return `${stem(doc.recoveredFrom)} (${t('Copia recuperada')})`;
  if (doc.origin === 'note') return t('Nueva nota');
  if (doc.origin === 'pasted') return t('Texto pegado');
  if (doc.origin === 'changelog') return t('Novedades');
  if (doc.origin === 'blank') return t('Nueva pestaña');
  return t('Bienvenido');
}

/** A tab that only shows the welcome page, a blank page or an untouched note can take the next document. */
export function reusable(tab) {
  const { doc } = tab;
  return !doc.dirty && !doc.frozen && (doc.origin === 'welcome' || doc.origin === 'blank' || doc.origin === 'note');
}

/** The outline is for rendered Markdown: Reading, Editor and the right half of Split. */
export const offersOutline = (tab) => !!tab && tab.doc.origin !== 'blank' && tab.doc.kind === 'markdown' && tab.mode !== 'source';

/** An empty tab that only kept a pane from being empty. */
const isPlaceholder = (tab) => (tab.doc.origin === 'welcome' || tab.doc.origin === 'blank') && reusable(tab);

/** What a tab takes to another window besides its document. */
const VIEW_FIELDS = ['mode', 'lastEditMode', 'remote', 'readerScroll', 'followsEnd', 'editorScroll', 'readingPlace', 'viewedPage'];

/** The file name offered by Save As and used for recovered drafts. */
export function suggestedName(doc) {
  if (doc.path || doc.link) return titleOf(doc);
  const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m.exec(doc.text)?.[1].replace(/[\\/:*?"<>|]/g, '').slice(0, 60).trim();
  return heading || t('Sin título');
}

/** The extension Save As offers: Markdown for notes, and a file keeps its own (maybe none). */
function saveExtension(doc) {
  if (doc.kind === 'markdown') return 'md';
  return extensionOf(doc.path ?? doc.recoveredFrom ?? (doc.link ? webName(doc.link) : '.txt'));
}

/** What a document keeps of a file that was read. */
const fieldsOf = ({ text, lineEnding, encoding, baseline, tail }) => ({ text, lineEnding, encoding, baseline, tail });

function openError(path, error) {
  const name = path.split(/[\\/]/).pop();
  const reason = error?.code === 'too-large' ? t('Elige un archivo de texto de hasta 5 MB.')
    : error?.code === 'not-text' ? t('No es un archivo de texto en UTF-8, UTF-16, GBK o GB18030.')
      : error?.message ?? String(error);
  return `${t('No se pudo abrir')} ${name}. ${reason}`;
}

/** While a page is read again, the tab still holds the old text. */
export const canCopyAll = (doc) => !doc.viewer && doc.origin !== 'blank' && doc.page !== 'loading';

export const encodingNames = { 'utf-8': 'UTF-8', 'utf-16le': 'UTF-16 LE', 'utf-16be': 'UTF-16 BE', gbk: 'GBK', gb18030: 'GB18030' };

export class Workbench {
  panes = $state([]);
  focusedPane = $state(0);
  /** The working folder (folder.svelte.js), or null. */
  folder = $state.raw(null);
  /** The window is changing its folder: nothing takes input meanwhile. */
  switching = $state(false);
  /** Bumped when the window comes to the front: other programs may have changed files and Git. */
  returns = $state(0);
  frozen = $state(false);
  ready = $state(false);
  message = $state(null);
  /** Hides the sidebar, the other pane and the bars. */
  focusMode = $state(false);
  /** The window stays above other applications. */
  floating = $state(false);
  /** Where a tab or file being dragged would land (drop.js); null when nothing is over the window. */
  dropTarget = $state.raw(null);
  /** The list on screen: 'files' (quick open), 'text' (search in the folder), 'tabs', or null. */
  picker = $state(null);
  /** The tab whose earlier versions are shown, or null. */
  historyOf = $state.raw(null);
  /** A script waiting for a yes or a no: `{ title, folder, text, answer }` (RunDialog.svelte). */
  confirmation = $state.raw(null);
  /** The tab shown as slides over the whole screen, or null. */
  presenting = $state.raw(null);
  seq = 0;
  /** Untitled documents answered "Don't save" during a quit that may still be called off. */
  pendingDiscards = new Set();
  /** Settles when the tabs are restored; lifecycle events and opens wait for it, in arrival order. */
  #started;
  #start;
  /** Opens (hand-over, drop, start) run one after another; close and quit wait for them. */
  #opens = Promise.resolve();
  /** Closing, reloading or saving a tab elsewhere, from the question to the last step. */
  #operations = new Set();
  /** Close and quit events are handled one at a time, each to its end. */
  #lifecycle = Promise.resolve();

  #createView;

  constructor(platform, { createView = () => null } = {}) {
    this.#createView = createView;
    this.platform = platform;
    this.windowLabel = platform.windowLabel;
    this.prefs = new Prefs(platform);
    this.recent = new Recent();
    this.updates = new Updates(this);
    this.panes = [this.#makePane()];
    this.#started = new Promise((resolve) => { this.#start = resolve; });
  }

  invoke(cmd, args) { return this.platform.invoke(cmd, args); }

  notify = (error) => {
    const text = typeof error === 'string' ? error : `${error?.message ?? error}`;
    this.message = { text, id: (this.message?.id ?? 0) + 1 };
  };

  /** Entry point for user actions: a failure becomes a visible message. */
  act(promise) { promise.catch(this.notify); }

  #makePane() {
    const pane = new Pane();
    pane.view = this.#createView(this);
    return pane;
  }

  get pane() { return this.panes[this.focusedPane]; }
  /** The focused pane's view. */
  get view() { return this.pane.view; }
  get tab() { return this.pane.selected; }
  get doc() { return this.pane.selected?.doc; }
  get workspace() { return this.folder?.path ?? null; }
  get tabs() { return this.panes.flatMap((pane) => pane.tabs); }

  paneOf(tab) { return this.panes.find((pane) => pane.tabs.includes(tab)); }

  makeTab({ mode, remote, scroll, ...fields }) {
    const doc = new Document({
      platform: this.platform, windowLabel: this.windowLabel, notify: this.notify,
      onReplace: (replaced) => this.textReplaced(this.tabs.find((tab) => tab.doc === replaced)),
      chooseEncoding: (changed, encodings) => this.#chooseEncoding(changed, encodings),
      onSaved: () => { if (this.folder) this.act(this.folder.refreshGit()); },
      ...fields,
    });
    // A file that finishes opening while the window closes is frozen with the rest.
    if (this.frozen) doc.freeze();
    const tab = new Tab(doc, { mode, remote: remote ?? this.prefs.values.remote, scroll });
    tab.lines = new LineChanges(doc, this);
    return tab;
  }

  /** Asked when a text has characters its file's encoding lacks, such as an emoji in GBK. Null: the file stays as it is. */
  async #chooseEncoding(doc, encodings) {
    const question = t('“%s” tiene caracteres que no existen en %s', titleOf(doc), encodingNames[doc.encoding]);
    const detail = t('UTF-8 sirve en casi todas partes. GB18030 sigue siendo legible para los programas chinos, salvo los más antiguos.');
    const [first, second] = encodings;
    const saveIn = (encoding) => t('Guardar en %s', encodingNames[encoding]);
    if (!second) return (await this.platform.confirm(`${question}\n\n${detail}`, saveIn(first), t('Cancelar'))) ? first : null;
    const answer = await this.platform.ask3(question, detail, { yes: saveIn(first), no: saveIn(second), cancel: t('Cancelar') });
    return { yes: first, no: second }[answer] ?? null;
  }

  changelogTab(fields) { return this.makeTab({ origin: 'changelog', text: changelog.replaceAll('\r\n', '\n'), ...fields }); }

  welcomeTab() { return this.makeTab({ origin: 'welcome', text: welcome[currentLanguage()] }); }

  /** A page to choose from: open, new, paste, recent folders and files (EmptyTab.svelte). */
  blankTab() { return this.makeTab({ origin: 'blank', text: '' }); }

  textReplaced(tab) { this.paneOf(tab).view?.documentReplaced(tab); }

  focusPane(pane) {
    const index = this.panes.indexOf(pane);
    if (index === this.focusedPane) return;
    this.focusedPane = index;
    this.reportLayout();
  }

  select(tab) {
    const pane = this.paneOf(tab);
    pane.selected = tab;
    this.focusedPane = this.panes.indexOf(pane);
    this.reportLayout();
  }

  /**
   * The pane on `side`, added when there is only one; without a side, `pane` itself, or the one
   * that is left if it was closed meanwhile.
   */
  #paneFor(pane, side) {
    if (!side) return this.panes.includes(pane) ? pane : this.panes[0];
    if (this.panes.length === 1) {
      const pane = this.#makePane();
      this.panes = side === 'left' ? [pane, ...this.panes] : [...this.panes, pane];
    }
    return side === 'left' ? this.panes[0] : this.panes[1];
  }

  #insert(tab, pane, before) {
    const index = pane.tabs.indexOf(before);
    pane.tabs.splice(index < 0 ? pane.tabs.length : index, 0, tab);
  }

  /**
   * Shows a new tab in `pane`, or beside it on `side`, in place of a reusable tab unless a new tab
   * or a position (`before` a tab; null for the end) is asked for.
   */
  place(tab, { newTab = false, pane = this.pane, side = null, before } = {}) {
    const target = this.#paneFor(pane, side);
    const current = target.selected;
    if (!newTab && before === undefined && current && reusable(current)) {
      target.tabs[target.tabs.indexOf(current)] = tab;
      this.act(current.doc.close());
    } else {
      this.#insert(tab, target, before);
    }
    this.select(tab);
    return tab;
  }

  /**
   * Moves a tab to `pane`, or beside it on `side`; `before` as in `place`. Without a position a
   * tab already in that pane stays where it is.
   */
  moveTab(tab, { pane, side = null, before }) {
    if (this.frozen) return;
    const source = this.paneOf(tab);
    if (side && this.panes.length === 1 && source.tabs.length === 1) return;
    const target = this.#paneFor(pane, side);
    if (before === tab || (source === target && before === undefined)) { this.select(tab); return; }
    if (source === target) source.tabs.splice(source.tabs.indexOf(tab), 1);
    else this.#takeOut(tab);
    const [first] = target.tabs;
    this.#insert(tab, target, before);
    if (source !== target && first && isPlaceholder(first)) this.#dropPlaceholder(target);
    this.select(tab);
  }

  #dropPlaceholder(pane) {
    const [placeholder] = pane.tabs.splice(0, 1);
    this.act(placeholder.doc.close());
  }

  /** Takes a tab out of its pane, which shows the tab next to it, or goes when it was the last one. */
  #takeOut(tab) {
    const pane = this.paneOf(tab);
    if (pane.view?.shown === tab) pane.view.leave();
    const index = pane.tabs.indexOf(tab);
    pane.tabs.splice(index, 1);
    if (!pane.tabs.length && this.panes.length === 2) {
      this.panes = this.panes.filter((item) => item !== pane);
      this.focusedPane = 0;
      return;
    }
    // The window and its folder stay, with an empty tab.
    if (!pane.tabs.length) pane.tabs.push(this.blankTab());
    // The user may have gone to another tab while this one was saving; that choice stays.
    if (pane.selected === tab) pane.selected = pane.tabs[Math.min(index, pane.tabs.length - 1)];
  }

  // ------------------------------------------------------------ windows

  /** How a new window with this one's folder starts. */
  #emptyWindow() { return { panes: [], focusedPane: 0, workspace: this.workspace }; }

  newWindow() { return this.invoke('open_window', { snapshot: this.#emptyWindow() }); }

  async setFloating(floating) {
    await this.invoke('set_floating', { windowLabel: this.windowLabel, floating });
    this.floating = floating;
  }

  /**
   * Moves a tab to another window, or to a new one, with its unsaved text, undo history and place.
   * The tab leaves this window only when it is in place there.
   */
  moveToWindow(tab, { toLabel = null, at = null } = {}) {
    return this.#operate(async () => {
      const { doc } = tab;
      // Alone in its window a tab has nothing to be separated from.
      if (doc.frozen || (!toLabel && this.tabs.length < 2)) return;
      doc.hold();
      let moved = false;
      try {
        await doc.moveTo((content) => {
          const { view: shownBy } = this.paneOf(tab);
          const savedEditor = shownBy ? shownBy.pack(tab) : tab.savedEditor;
          const view = Object.fromEntries(VIEW_FIELDS.map((field) => [field, tab[field]]));
          return this.invoke('move_tab', {
            toLabel, snapshot: this.#emptyWindow(),
            payload: { ...content, fromLabel: this.windowLabel, view: { ...view, savedEditor }, collapsed: [...tab.collapsed], run: tab.run?.pack(), at },
          });
        });
        moved = true;
      } finally {
        if (!moved) doc.release();
      }
      const last = this.tabs.length === 1;
      this.#takeOut(tab);
      this.reportLayout();
      // Its document went to another window: nothing is left to do here.
      if (last) await this.#closeThisWindow();
      if (doc.path) await this.invoke('unwatch', { path: doc.path, windowLabel: this.windowLabel });
    });
  }

  /** Takes over a tab sent by `moveToWindow` in another window. It stays held until it is on screen. */
  async #receive({ docId, tabId, text, moved, fromLabel, view, collapsed, run }) {
    const tab = this.makeTab({ docId, tabId, text, moved });
    Object.assign(tab, view);
    for (const index of collapsed) tab.collapsed.add(index);
    if (run) tab.run = new Run(run);
    tab.doc.hold();
    const { path, key } = tab.doc;
    if (!path) return tab;
    await this.invoke('watch', { path, windowLabel: this.windowLabel });
    try {
      await this.invoke('transfer_owner', { key, fromLabel, toLabel: this.windowLabel, tabId });
    } catch (error) {
      await this.invoke('unwatch', { path, windowLabel: this.windowLabel });
      throw error;
    }
    return tab;
  }

  /** The tab is here for good: its recovery record names this window, and the file is looked at again. */
  #settled({ doc }) {
    if (this.frozen) doc.freeze();
    doc.release();
    if (doc.dirty) this.act(doc.writeRecovery());
    // A change on disk during the move was heard by neither window.
    if (doc.path) this.act(this.invoke('stat_document', { path: doc.path }).then((baseline) => doc.externalChange(baseline)));
  }

  #adopt({ id, payload }) {
    return this.#operate(async () => {
      await this.#started;
      let error = null;
      try {
        // Its answer to a close or quit is already given, without this tab.
        if (this.frozen) throw new Error(t('La ventana se está cerrando.'));
        // The tabs on screen are about to be replaced.
        if (this.switching) throw new Error(t('La ventana está cambiando de carpeta.'));
        const tab = await this.#receive(payload);
        this.place(tab, { pane: payload.at ? dropTargetAt(this, payload.at.x, payload.at.y)?.pane : undefined });
        this.#settled(tab);
      } catch (failure) {
        error = failure.message;
      }
      await this.invoke('adopt_reply', { id, error });
    });
  }

  newTab() { return this.place(this.blankTab(), { newTab: true }); }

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
   * open (that tab is shown instead) or cannot be opened (the user is told). `restoring`: a file
   * open elsewhere stays there, and nothing comes to the front.
   */
  async #load(path, tabId, { restoring = false, line = null } = {}) {
    const requestId = crypto.randomUUID();
    const claim = await this.invoke('claim_open', { path, windowLabel: this.windowLabel, tabId, requestId });
    if (claim.status === 'owned' && restoring) return null;
    if (claim.status === 'owned') {
      if (claim.windowLabel === this.windowLabel) {
        const tab = this.tabs.find((item) => item.tabId === claim.tabId);
        if (tab) this.#show(tab, line);
      } else {
        await this.invoke('focus_window', { windowLabel: claim.windowLabel, tabId: claim.tabId, line });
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

  /** Brings a tab to the front, at `line` when there is one. */
  #show(tab, line = null) {
    this.select(tab);
    if (line === null) return;
    const place = { line, exact: true };
    const { view } = this.paneOf(tab);
    if (view?.shown === tab) view.goTo(place); else tab.goTo = place;
  }

  /** Every open goes through one chain (see openPaths): close and quit wait for it. */
  openPath(path, options) {
    // The pane it was asked for in, wherever the focus is when the file has been read.
    const at = { pane: this.pane, ...options };
    return this.#enqueueOpen(() => this.#openOne(path, at));
  }

  /**
   * `dropped`: a file already open in this window moves to where it was dropped, and an image goes
   * into the document. `line`: the line to show, instead of where reading stopped.
   */
  async #openOne(path, { newTab = false, pane, side, before, dropped = false, line = null } = {}) {
    // A tab on its way out still owns its file; only what is left after that can be shown.
    await this.#operationsDone();
    if (await this.invoke('is_dir', { path })) { await this.#openFolder(path); return; }
    if (isOffice(path)) { await this.invoke('open_with_system', { path }); return; }
    if (dropped && !side && before === undefined && isImage(path)) {
      const { selected } = this.panes.includes(pane) ? pane : this.pane;
      if (selected.doc.kind === 'markdown' && !selected.doc.link && !isPlaceholder(selected)) { await this.#insertImage(selected, path); return; }
    }
    const existing = this.tabs.find((tab) => tab.doc.path === path);
    if (existing) {
      if (dropped) this.moveTab(existing, { pane, side, before });
      else this.#show(existing, line);
      return;
    }
    const tabId = crypto.randomUUID();
    const loaded = await this.#load(path, tabId, { line });
    if (!loaded) return;
    const tab = this.makeTab({ origin: 'file', ...fieldsOf(loaded.result), path, key: loaded.key, tabId });
    // A log opens at its end.
    const stopped = tab.doc.readOnly ? null : await this.invoke('get_position', { path });
    if (line !== null) tab.goTo = { line, exact: true };
    else if (stopped) tab.goTo = { line: stopped, exact: false };
    this.place(tab, { newTab, pane, side, before });
    await this.#install(path, loaded);
  }

  /**
   * Reads a Markdown or text document from the web in a tab. One already showing it comes to the
   * front, in any window. The page is asked for once the tab is on screen (Pane.svelte).
   */
  openLink(href, { pane = this.pane } = {}) {
    const link = rawURL(href);
    return this.#enqueueOpen(async () => {
      await this.#operationsDone();
      const existing = this.tabs.find((tab) => tab.doc.link === link);
      if (existing) { this.#show(existing); return; }
      for (const { windowLabel, snapshot } of await this.invoke('other_windows', { windowLabel: this.windowLabel })) {
        const ref = snapshot.panes.flatMap((item) => item.tabs).find((item) => item.link === link);
        if (ref) { await this.invoke('focus_window', { windowLabel, tabId: ref.tabId }); return; }
      }
      this.place(this.makeTab({ origin: 'web', link }), { pane });
    });
  }

  /** What was pasted: a document, or the one its only link leads to. */
  readPasted(text) {
    const link = linkIn(text);
    if (link) this.act(this.openLink(link)); else this.showPasted(text);
  }

  showChangelog() {
    const open = this.tabs.find((tab) => tab.doc.origin === 'changelog');
    if (open) this.select(open); else this.place(this.changelogTab());
  }

  async save(tab = this.tab) {
    if (!tab.doc.path) return this.saveAs(tab);
    if (tab.doc.readOnly) return true;
    return !['conflict', 'cancelled'].includes(await tab.doc.save());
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

  /** The whole file is copied when it is only read: a viewed one has no text, and of a long log only the end is here. */
  saveAs(tab = this.tab) { return tab.doc.readOnly && tab.doc.path ? this.saveCopy(tab.doc.path) : this.#operate(() => this.#saveAs(tab)); }

  async #saveAs(tab) {
    // There is no text yet.
    if (tab.doc.link && tab.doc.page !== 'ready') return false;
    const extension = saveExtension(tab.doc);
    const path = await this.platform.saveDialog(suggestedName(tab.doc) + (extension && `.${extension}`), extension);
    if (!path) return false;
    if ((await tab.doc.saveAs(path)) !== 'saved') return false;
    tab.fitMode();
    // Relative images now resolve against the new folder.
    const { view } = this.paneOf(tab);
    if (view?.shown === tab) view.kindChanged();
    if (this.folder) this.act(this.refreshWorkspace());
    this.reportLayout();
    return true;
  }

  /** Ctrl+R (asks when there are edits), or "use the one on disk" in a conflict (`ask: false`). */
  reload(tab = this.tab, options) { return this.#operate(() => this.#reload(tab, options)); }

  async #reload(tab, { ask = true } = {}) {
    const { doc } = tab;
    // Frozen: another close or reload has it, or the window is closing.
    if (doc.frozen) return;
    if (doc.link) { await doc.load(); return; }
    if (!doc.path) return;
    // Held from the question on: an autosave must not write the edits it offers to throw away.
    doc.hold();
    try {
      if (ask && doc.dirty && !(await this.platform.confirm(t('¿Descartar tus cambios y volver a cargar el archivo?'), t('Volver a cargar'), t('Cancelar')))) return;
      await doc.reload();
    } finally {
      doc.release();
    }
  }

  /**
   * Saves a file, or asks about untitled text. Resolves to 'saved', 'discard' (nothing is thrown
   * away yet), 'cancelled' or 'failed'.
   */
  async #settle(tab) {
    const { doc } = tab;
    if (!doc.dirty) return 'saved';
    if (!doc.path) {
      const answer = await this.platform.ask3(t('¿Guardar los cambios de “%s”?', titleOf(doc)), t('Si no los guardas, se perderán.'),
        { yes: t('Guardar…'), no: t('No guardar'), cancel: t('Cancelar') });
      if (answer === 'no') return 'discard';
      if (answer !== 'yes' || !(await this.saveAs(tab))) return 'cancelled';
    }
    // The document is frozen, so this saves the last of the text (or finds an autosave already did).
    await doc.save();
    return doc.dirty ? 'failed' : 'saved';
  }

  /**
   * Settles every unsaved tab before a quit or a change of folder, showing each while it is asked
   * about. Afterwards every pane shows what it showed before. `stopped` is the tab that called it
   * off, if any; `discards` are the drafts answered "Don't save", which stay unsaved until the
   * caller goes through with it.
   */
  async #settleAll() {
    const selected = new Map(this.panes.map((pane) => [pane, pane.selected]));
    const { focusedPane } = this;
    const discards = [];
    let stopped = null;
    for (const tab of this.tabs) {
      if (!tab.doc.dirty) continue;
      this.select(tab);
      let outcome;
      try {
        outcome = await this.#settle(tab);
      } catch (error) {
        this.notify(error);
        outcome = 'failed';
      }
      if (outcome === 'discard') discards.push(tab.doc);
      else if (outcome !== 'saved') { stopped = tab; break; }
    }
    for (const [pane, tab] of selected) pane.selected = tab;
    this.focusedPane = focusedPane;
    return { stopped, discards };
  }

  #closeThisWindow() { return this.invoke('close_window', { windowLabel: this.windowLabel }); }

  /**
   * Closes a tab after saving or asking. The last one of a pane closes the pane; the last document
   * of the window leaves an empty tab, and closing that one closes the window.
   */
  closeTab(tab = this.tab) { return this.#operate(() => this.#closeTab(tab)); }

  async #closeTab(tab) {
    // Frozen: already closing, or the window is closing.
    if (tab.doc.frozen) return false;
    if (this.tabs.length === 1 && tab.doc.origin === 'blank') { await this.#closeThisWindow(); return true; }
    // What is saved or asked about is on screen; closing any other tab leaves the shown one alone.
    if (tab.doc.dirty) this.select(tab);
    // From Ctrl+W on, the text is what gets saved or thrown away; nothing typed after it is lost.
    tab.doc.hold();
    let closed = false;
    try {
      const outcome = await this.#settle(tab);
      if (outcome === 'discard') await tab.doc.discard();
      else if (outcome !== 'saved') return false;
      await tab.doc.close();
      closed = true;
      await this.endRun(tab);
    } finally {
      if (!closed) tab.doc.release();
    }
    this.#takeOut(tab);
    this.reportLayout();
    return true;
  }

  /** Closes the other tabs of its pane, asking as usual; an answer that keeps one ends it. */
  async closeOthers(tab) {
    for (const other of this.paneOf(tab).tabs.filter((item) => item !== tab)) if (!(await this.closeTab(other))) return;
  }

  /** Closes a pane without closing its documents: its tabs join the other pane (macOS closePane). */
  closePane(pane) {
    const other = this.panes.find((item) => item !== pane);
    if (this.panes.length !== 2) return;
    pane.view?.leave();
    const selected = pane.selected;
    const moving = pane.tabs.filter((tab) => !isPlaceholder(tab));
    for (const tab of pane.tabs) if (!moving.includes(tab)) this.act(tab.doc.close());
    other.tabs.push(...moving);
    if (other.tabs.length > 1 && isPlaceholder(other.tabs[0])) this.#dropPlaceholder(other);
    this.panes = this.panes.filter((item) => item !== pane);
    this.focusedPane = 0;
    if (moving.includes(selected)) other.selected = selected;
    else if (!other.tabs.includes(other.selected)) [other.selected] = other.tabs;
    this.reportLayout();
  }

  // ------------------------------------------------------------ notes, copies and images

  /** Opens the note a `[[link]]` in `tab` names: beside it first, then anywhere in the folder; or offers to create it. */
  async openWikiLink(target, tab) {
    const note = noteOf(target);
    const from = tab.doc.path ?? (this.workspace && `${this.workspace}/.`);
    if (!note) return;
    if (!from) throw new Error(t('Guarda el documento o abre una carpeta para seguir sus enlaces.'));
    const pane = this.paneOf(tab);
    const names = noteNames(note);
    const found = await this.invoke('first_file', { paths: names.map((name) => linkedPath(from, name)) }) ?? findNote(note, this.folder?.texts ?? []);
    if (found) { await this.openPath(found, { pane }); return; }
    const path = linkedPath(from, names[0]);
    const question = `${t('“%s” todavía no existe', noteTitle(note))}\n\n${t('¿Crear %s en %s?', names[0], folderName(linkedPath(from, '.')))}`;
    if (!(await this.platform.confirm(question, t('Crear nota'), t('Cancelar')))) return;
    await this.invoke('create_note', { path, text: `# ${noteTitle(note)}\n\n` });
    this.act(this.refreshWorkspace());
    await this.openPath(path, { pane });
  }

  /** Copies a file beside itself, with the unsaved text when it is open here, and opens the copy. */
  async duplicate(path) {
    const doc = this.tabs.find((tab) => tab.doc.path === path)?.doc;
    const send = (encoding) => this.invoke('duplicate_file', { path, word: t('copia'), text: doc?.dirty ? doc.text : null, lineEnding: doc?.lineEnding ?? 'lf', encoding });
    const stored = doc?.dirty ? await doc.storing(send) : { result: await send('utf-8') };
    if (stored) await this.#openCopy(stored.result);
  }

  async saveCopy(path) {
    const copy = await this.platform.saveDialog(path, extensionOf(path));
    if (!copy) return;
    await this.invoke('copy_file', { from: path, to: copy });
    await this.#openCopy(copy);
  }

  async #openCopy(path) {
    this.act(this.refreshWorkspace());
    await this.openPath(path, { newTab: true });
  }

  /**
   * Puts the whole source on the clipboard, with unsaved edits, whatever the mode or the selection.
   * Of a long log only the end is here. Nothing to copy leaves the clipboard alone.
   */
  async copyAll(tab = this.tab) {
    if (!canCopyAll(tab.doc) || !tab.doc.text) return;
    await navigator.clipboard.writeText(tab.doc.text);
    tab.copied = true;
    clearTimeout(tab.copiedReset);
    tab.copiedReset = setTimeout(() => { tab.copied = false; }, COPIED);
  }

  /** Copies a file from its menu: the text of its tab here, or else what is on disk. */
  async copyFile(path) {
    const open = this.tabs.find((tab) => tab.doc.path === path);
    if (open) { await this.copyAll(open); return; }
    let text;
    try {
      text = await this.invoke('read_text', { path });
    } catch (error) {
      if (!['too-large', 'not-text'].includes(error?.code)) throw error;
      throw new Error(t('No se pudo copiar %s. Solo se copian archivos de texto de hasta 5 MB.', fileName(path)));
    }
    if (text) await navigator.clipboard.writeText(text);
  }

  toggleFavorite(path) { return this.invoke('toggle_favorite', { path }); }

  #needsPath() { return new Error(t('Guarda el documento antes de añadir imágenes; se guardan junto a él.')); }

  /** An image file dropped on a document: linked where it is, or copied into `assets/`. */
  async #insertImage(tab, image) {
    const { doc } = tab;
    if (!doc.path) throw this.#needsPath();
    const place = await this.invoke('add_image', { docPath: doc.path, image });
    const { view } = this.paneOf(tab);
    if (view.shown === tab) view.insert(`![${stem(image)}](${place.replace(/[ ()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)})`);
  }

  /** An image pasted into the editor: kept in `assets/`. Resolves to the Markdown that shows it. */
  async pasteImage(doc, file) {
    if (!doc.path) throw this.#needsPath();
    const url = await new Promise((resolve, reject) => {
      const reader = Object.assign(new FileReader(), { onload: () => resolve(reader.result), onerror: () => reject(reader.error) });
      reader.readAsDataURL(file);
    });
    const extension = file.type.slice('image/'.length).replace('jpeg', 'jpg').replace('svg+xml', 'svg');
    return `![](${await this.invoke('save_image', { docPath: doc.path, extension, data: url.slice(url.indexOf(',') + 1) })})`;
  }

  // ------------------------------------------------------------ running (never what comes from the web)

  /** Where the commands of a document run: its folder, the working folder, or the user's own (null). */
  folderOf(doc) { return doc.path ? linkedPath(doc.path, '.') : this.workspace; }

  openTerminal(folder) { return this.invoke('open_terminal', { folder, terminal: this.prefs.values.terminal }); }

  /** Whether the shell code in a document gets a button to run it. */
  canRun(doc) { return !doc.link && (doc.kind === 'markdown' || !!this.scriptShellOf(doc)); }

  /** The shell for a document that is a script file, or null. */
  scriptShellOf(doc) { return doc.path && !doc.link ? scriptShell(doc.path) : null; }

  /** Runs the script a tab shows, saved first, with the interpreter its first line asks for. */
  async runScript(tab) {
    const { doc } = tab;
    const shell = this.scriptShellOf(doc);
    if (!shell || (doc.dirty && !(await this.save(tab)))) return;
    await this.#run(tab, { shell, text: doc.text, path: doc.path, title: fileName(doc.path) });
  }

  /** Runs a block of shell code from a document. */
  async runCode(tab, code, language) {
    const { doc } = tab;
    const shell = runnableShell(language);
    if (!shell || !this.canRun(doc)) return;
    if (this.scriptShellOf(doc)) { await this.runScript(tab); return; }
    await this.#run(tab, { shell, text: code, path: null, title: `${language} · ${titleOf(doc)}` });
  }

  /** Always asks, with the whole text on screen: a document can hold any command. */
  async #run(tab, { shell, text, path, title }) {
    const folder = this.folderOf(tab.doc);
    const agreed = await new Promise((answer) => { this.confirmation = { title, folder, text, answer }; });
    this.confirmation = null;
    if (!agreed) return;
    await this.endRun(tab);
    const run = new Run({ title });
    tab.run = run;
    try {
      await this.invoke('run_script', { id: run.id, shell, text, path, folder });
    } catch (error) {
      tab.run = null;
      throw error.code === 'no-bash' ? new Error(t('Para ejecutar código de shell hace falta Git para Windows.')) : error;
    }
  }

  #runOf(id) { return this.tabs.find((tab) => tab.run?.id === id)?.run; }

  stopRun(run) {
    run.stopped = true;
    return this.invoke('stop_run', { id: run.id });
  }

  /** The tab goes, or its output: whatever still runs is stopped. */
  async endRun(tab) {
    const { run } = tab;
    tab.run = null;
    if (run?.running) await this.stopRun(run);
  }

  /** The window goes, with everything run from it. */
  async #endRuns() {
    for (const result of await Promise.allSettled(this.tabs.map((tab) => this.endRun(tab)))) if (result.status === 'rejected') console.error(result.reason);
  }

  // ------------------------------------------------------------ exporting and printing

  /** What there is to export of an open tab, or of a file from the sidebar: with its unsaved text when it is open. */
  async #forPaper({ tab, path }) {
    const open = tab ?? this.tabs.find((item) => item.doc.path === path);
    if (open) {
      const { text, kind, path: file, link } = open.doc;
      return { text, kind, path: file, link, remote: open.remote, title: titleOf(open.doc) };
    }
    const { text } = await this.invoke('read_document', { path });
    return { text, kind: kindOf(path, text), path, link: null, remote: this.prefs.values.remote, title: stem(path) };
  }

  /** `format` is 'html' or 'pdf'. */
  async export(source, format) {
    const doc = await this.#forPaper(source);
    const folder = this.folderOf(doc);
    const name = `${doc.title.replace(/[\\/:*?"<>|]/g, '')}.${format}`;
    const path = await this.platform.saveDialog(folder ? linkedPath(`${folder}/.`, name) : name, format);
    if (!path) return;
    if (format === 'pdf') await writePDF(this, doc, path);
    // The dialog has asked about a file that is there already.
    else await this.invoke('write_document', { path, text: await toHTML(doc), lineEnding: 'lf', encoding: 'utf-8', expected: null });
    this.notify(t('Exportado: %s', fileName(path)));
    this.act(this.refreshWorkspace());
  }

  async print(source) { await print(this, await this.#forPaper(source)); }

  // ------------------------------------------------------------ slides

  present(tab) { if (tab.doc.kind === 'markdown' && tab.doc.text.trim()) this.presenting = tab; }

  // ------------------------------------------------------------ version history

  showHistory(tab) { this.select(tab); this.historyOf = tab; }

  /** Puts an earlier version back and saves it. The text on screen is kept first, so this can be taken back too. */
  async restoreVersion(tab, text) {
    await this.invoke('keep_version', { path: tab.doc.path, text: tab.doc.text });
    const { view } = this.paneOf(tab);
    if (view.shown !== tab) return;
    view.replaceText(text);
    await this.save(tab);
  }

  // ------------------------------------------------------------ working folder

  /** Opens a working folder in this window, or in a new one. A window already showing it comes to the front. */
  openFolder(path, options) { return this.#enqueueOpen(() => this.#openFolder(path, options)); }

  closeFolder() { return this.#enqueueOpen(() => this.#switchFolder(null)); }

  async #openFolder(wanted, { newWindow = false } = {}) {
    const { path, windowLabel } = await this.invoke('find_folder', { path: wanted });
    if (!path) {
      await this.invoke('remove_recent_folder', { path: wanted });
      await this.platform.message(t('Se ha quitado de las carpetas recientes.'), t('La carpeta “%s” ya no existe.', folderName(wanted)));
      return;
    }
    if (windowLabel === this.windowLabel) return;
    if (windowLabel) { await this.invoke('focus_window', { windowLabel, tabId: null }); return; }
    if (!newWindow) { await this.#switchFolder(path); return; }
    const saved = await this.#folderTabs(path);
    await this.invoke('add_recent_folder', { path });
    await this.invoke('open_window', { snapshot: { panes: [], focusedPane: 0, ...saved, workspace: path } });
  }

  /** The tabs a folder had when a window last left it, as new tabs; null when there are none. */
  async #folderTabs(path) {
    const saved = await this.invoke('folder_tabs', { path });
    if (!saved) return null;
    return {
      ...saved,
      panes: saved.panes.map((pane) => {
        const tabs = pane.tabs.map((tab) => ({ ...tab, tabId: crypto.randomUUID() }));
        return { tabs, selected: tabs[pane.tabs.findIndex((tab) => tab.tabId === pane.selected)]?.tabId ?? null };
      }),
    };
  }

  /** Keeps the folder's tabs for the next time it is opened. Untitled text is not part of them. */
  async #rememberFolder() {
    const { panes, focusedPane, workspace } = this.snapshot();
    const kept = panes.map((pane) => ({ ...pane, tabs: pane.tabs.filter((tab) => tab.path || tab.link) })).filter((pane) => pane.tabs.length);
    await this.invoke('remember_folder_tabs', { path: workspace, snapshot: { panes: kept, focusedPane: Math.min(focusedPane, Math.max(0, kept.length - 1)), workspace } });
  }

  /**
   * Changes the folder the way an editor switches projects: the tabs are kept under the folder being
   * left and closed, then those the new folder had come back. A window without a folder keeps its
   * documents; they belong to the new folder from now on. Runs in the chain of opens, so closing the
   * window and quitting wait for it.
   */
  async #switchFolder(path) {
    await this.#operationsDone();
    this.switching = true;
    try {
      const keepsDocuments = !this.folder && this.tabs.some((tab) => !reusable(tab));
      if (this.folder && !(await this.#leaveFolder())) return;
      const saved = path && !keepsDocuments ? await this.#folderTabs(path) : null;
      if (path) await this.invoke('add_recent_folder', { path });
      this.folder = path ? new Folder(path, this) : null;
      if (path) this.act(this.refreshWorkspace());
      const panes = saved ? await this.#restorePanes(saved) : [];
      if (panes.length) this.#replacePanes(panes, saved.focusedPane);
      this.reportLayout();
    } finally {
      this.switching = false;
    }
  }

  /** Settles the tabs, remembers them under the folder and closes them. False when it was called off. */
  async #leaveFolder() {
    const docs = this.tabs.map((tab) => tab.doc);
    for (const doc of docs) doc.hold();
    let left = false;
    try {
      await Promise.all(docs.map((doc) => doc.idle()));
      const { stopped } = await this.#settleAll();
      if (stopped) { this.select(stopped); return false; }
      // After the questions, so a note saved under a name just now is among them.
      await this.#rememberFolder();
      left = true;
    } finally {
      if (!left) for (const doc of docs) doc.release();
    }
    const pane = this.#makePane();
    pane.tabs.push(this.blankTab());
    // The new folder may hold some of the same files, so these are given up first.
    await this.#replacePanes([pane], 0);
    return true;
  }

  /** Shows other panes; resolves once the files of the tabs before them are given up. */
  async #replacePanes(panes, focusedPane) {
    const before = this.tabs;
    for (const pane of panes) pane.selected ??= pane.tabs[0];
    this.panes = panes;
    this.focusedPane = Math.min(focusedPane, panes.length - 1);
    for (const result of await Promise.allSettled(before.flatMap((tab) => [tab.doc.close(), this.endRun(tab)]))) if (result.status === 'rejected') this.notify(result.reason);
  }

  async refreshWorkspace() {
    const { folder } = this;
    if (!folder) return;
    try {
      await folder.refresh();
    } catch (error) {
      if (this.folder === folder) { this.folder = null; this.reportLayout(); }
      throw error;
    }
  }

  /** The window came to the front. */
  returned() {
    this.returns++;
    this.act(this.refreshWorkspace());
  }

  // ------------------------------------------------------------ session

  snapshot() {
    return {
      panes: this.panes.map((pane) => ({
        tabs: pane.tabs.map((tab) => ({ tabId: tab.tabId, path: tab.doc.path, link: tab.doc.link, origin: tab.doc.origin, mode: tab.mode, scroll: tab.readerScroll })),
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
        const loaded = await this.#load(record.path, record.tabId, { restoring: true });
        if (loaded) {
          await this.#install(record.path, loaded, { remember: false });
          return this.makeTab({ origin: 'file', ...fieldsOf(loaded.result), path: record.path, key: loaded.key, ...draft });
        }
      }
      return this.makeTab({ origin: 'note', recoveredFrom: record.path, ...draft });
    }
    if (ref.path) {
      const loaded = await this.#load(ref.path, ref.tabId, { restoring: true });
      if (!loaded) return null;
      await this.#install(ref.path, loaded, { remember: false });
      return this.makeTab({ origin: 'file', ...fieldsOf(loaded.result), path: ref.path, key: loaded.key, tabId: ref.tabId, ...view });
    }
    if (ref.link) return this.makeTab({ origin: 'web', link: ref.link, tabId: ref.tabId, ...view });
    if (ref.origin === 'changelog') return this.changelogTab({ tabId: ref.tabId, ...view });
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

  /** The panes of a snapshot with the tabs that could come back, preferring their recovery `records`. */
  async #restorePanes(snapshot, records = new Map()) {
    const panes = [];
    for (const saved of snapshot.panes) {
      const pane = this.#makePane();
      for (const ref of saved.tabs) {
        const entry = records.get(ref.tabId);
        records.delete(ref.tabId);
        const tab = await this.#restoreOne(ref, entry);
        if (tab) pane.tabs.push(tab);
      }
      pane.selected = pane.tabs.find((tab) => tab.tabId === saved.selected) ?? pane.tabs[0] ?? null;
      if (pane.tabs.length) panes.push(pane);
    }
    return panes;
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
    await this.platform.listen('show-tab', this.#whenReady((event) => {
      const tab = this.tabs.find((item) => item.tabId === event.payload.tabId);
      if (tab) this.#show(tab, event.payload.line);
    }));
    // From the list of all tabs in another window. A question about a draft comes to the front.
    await this.platform.listen('close-tab', this.#whenReady(async (event) => {
      const tab = this.tabs.find((item) => item.tabId === event.payload.tabId);
      if (tab?.doc.dirty && !tab.doc.path) await this.invoke('focus_window', { windowLabel: this.windowLabel, tabId: null });
      if (tab) await this.closeTab(tab);
    }));
    await this.platform.listen('run-output', ({ payload }) => this.#runOf(payload.id)?.append(payload.text));
    await this.platform.listen('run-ended', ({ payload }) => this.#runOf(payload.id)?.ended(payload.status));
    await this.platform.listen('adopt-tab', (event) => this.act(this.#adopt(event.payload)));
    const init = await this.invoke('get_window_init', { windowLabel: this.windowLabel });
    // The start's own paths come before anything handed over while the tabs are restored.
    const startOpens = this.openPaths(init.pendingOpens);
    this.prefs.apply(init.prefs);
    this.recent.apply(await this.invoke('get_recent_files'));

    const records = new Map(init.recovery.map((entry) => [entry.record.tabId, entry]));
    const panes = await this.#restorePanes(init.snapshot ?? { panes: [] }, records);
    if (!panes.length) panes.push(this.#makePane());
    let adopted = null;
    if (init.adopt) {
      try {
        adopted = await this.#receive(init.adopt.payload);
        panes[0].tabs.push(adopted);
        panes[0].selected = adopted;
      } catch (error) {
        await this.invoke('adopt_reply', { id: init.adopt.id, error: error.message });
      }
    }
    for (const entry of records.values()) {
      const tab = await this.#restoreOne(null, entry);
      panes[0].tabs.push(tab);
      panes[0].selected ??= tab;
    }
    if (!panes[0].tabs.length) {
      // Only the first window ever greets with the welcome page.
      const tab = init.snapshot ? this.blankTab() : this.welcomeTab();
      panes[0].tabs.push(tab);
      panes[0].selected = tab;
    }
    this.panes = panes;
    this.focusedPane = Math.min(init.snapshot?.focusedPane ?? 0, panes.length - 1);
    if (init.snapshot?.workspace) {
      this.folder = new Folder(init.snapshot.workspace, this);
      this.act(this.refreshWorkspace());
    }
    this.ready = true;
    this.reportLayout();
    this.#start();
    if (adopted) {
      this.#settled(adopted);
      await this.invoke('adopt_reply', { id: init.adopt.id, error: null });
    }
    await startOpens;
  }

  /**
   * Paths handed over at start, by a second instance, dropped (`target` says where), or kept while
   * a quit was called off. One that cannot be opened is reported and the others still open.
   */
  openPaths(paths, target) {
    return this.#enqueueOpen(async () => {
      for (const path of paths) {
        try {
          await this.#openOne(path, { ...target, dropped: !!target });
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
    // The window closes regardless: at worst the folder opens with older tabs next time.
    if (ok && this.folder) await this.#rememberFolder().catch((error) => console.error(error));
    if (ok) await this.#endRuns();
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

  /** Ctrl+Q or an update: every dirty document is saved or asked about; "Don't save" waits for the commit. */
  async #quitPrepare(id) {
    this.freeze();
    await this.#idle();
    const { stopped, discards } = await this.#settleAll();
    this.pendingDiscards = new Set(discards);
    await this.#reply(id, { ok: !stopped, snapshot: this.snapshot(), seq: ++this.seq });
    if (!stopped) return;
    // The window that called the quit off goes back to work at once (Rust sends quit-abort only to
    // the windows before it), with the tab that stopped it on screen.
    this.#quitAbort();
    this.select(stopped);
  }

  #quitAbort(message) {
    this.pendingDiscards.clear();
    this.unfreeze();
    if (message) this.notify(`${t('No se pudo salir')}: ${message}`);
  }

  async #quitCommit(id) {
    // All at once, so no draft's recovery timer fires while another draft is being deleted.
    const discards = [...this.pendingDiscards].map((doc) => doc.discard());
    this.pendingDiscards.clear();
    // The quit goes on regardless: a record left behind only brings the draft back next time.
    for (const result of await Promise.allSettled(discards)) if (result.status === 'rejected') console.error(result.reason);
    await this.#endRuns();
    await this.#reply(id, { ok: true });
  }
}
