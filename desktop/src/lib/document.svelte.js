// One open document (contract.md §8). Its text, version and undo history live in this window.
// Everything that touches the disk or the recovery record runs on the document's own chain,
// one operation at a time, so a save, a save-as, a reload and a close never overlap.

import { isReadOnly, kindOf, viewerOf } from './fileTypes.js';
import { webKind } from './web.js';

export const AUTOSAVE_DELAY = 900;
export const RECOVERY_IDLE = 1000;
export const RECOVERY_MAX = 5000;

export class Document {
  origin = $state('welcome');
  /** What the file is shown as (fileTypes.js). Notes, pasted text and the welcome page are Markdown. */
  kind = $state('markdown');
  path = $state(null);
  text = $state('');
  version = $state(0);
  savedVersion = $state(0);
  conflict = $state(null);
  /** The window is closing or quitting. */
  windowFrozen = $state(false);
  /** One operation deciding this document's text holds it: closing its tab, reloading it. */
  held = $state(false);
  saving = $state(false);
  savedAt = $state(null);
  /** The file this untitled copy was recovered from. */
  recoveredFrom = $state(null);
  /** The address of a document read from the web; it is only read until it is saved as a file. */
  link = $state(null);
  /** Of that document: 'unread', 'loading', 'ready' or `{ error }`. Null for any other. */
  page = $state.raw(null);
  key = null;
  lineEnding = 'lf';
  /** How the file is stored (encoding.rs). It is saved the way it was found. */
  encoding = $state('utf-8');
  /** The part of a long log `text` is (`{ start, end }` in bytes); null when it is the whole file. */
  tail = $state.raw(null);
  baseline = null;
  /** Version in the recovery record on disk; null when there is none. */
  recoveryVersion = null;
  /** Another program deleted the file. The text here is the only copy, even when nothing was typed. */
  missing = false;
  /** Bumped by discard and reload: saves queued before that are skipped. */
  saveGeneration = 0;

  #platform;
  #windowLabel;
  #notify;
  #onReplace;
  #onSaved;
  #chooseEncoding;
  #chain = Promise.resolve();
  #autosaveTimer = null;
  #recoveryIdle = null;
  #recoveryMax = null;
  #hasRecord = false;
  /** The version for which the user chose no other encoding: it is not asked about again by itself. */
  #unencoded = null;
  /** Another window has the document now; whatever is still queued here is void. */
  #movedAway = false;
  /** Counts the times the page was asked for: only the last answer is taken. */
  #request = 0;
  /** The newest change on disk not looked at yet; undefined when there is none. */
  #pendingChange;

  constructor({ platform, windowLabel, notify, onReplace, onSaved = () => {}, chooseEncoding = async () => null, docId = crypto.randomUUID(), tabId = crypto.randomUUID(),
    origin, kind = 'markdown', text = '', path = null, key = null, baseline = null, lineEnding = 'lf', encoding = 'utf-8', tail = null, version = 0, dirty = false, recoveredFrom = null, link = null, moved = null }) {
    this.#platform = platform;
    this.#windowLabel = windowLabel;
    this.#notify = notify;
    this.#onReplace = onReplace;
    this.#onSaved = onSaved;
    this.#chooseEncoding = chooseEncoding;
    this.docId = docId;
    this.tabId = tabId;
    this.origin = origin;
    this.text = text;
    this.path = path;
    this.kind = path ? kindOf(path, text) : kind;
    this.key = key;
    this.baseline = baseline;
    this.lineEnding = lineEnding;
    this.encoding = encoding;
    this.tail = tail;
    this.version = version;
    this.recoveredFrom = recoveredFrom;
    this.link = link;
    this.page = link && 'unread';
    // A restored draft is unsaved, and its recovery record is still on disk.
    this.savedVersion = dirty ? -1 : version;
    if (dirty) { this.recoveryVersion = version; this.#hasRecord = true; }
    // Moved here from another window: everything as it was there (see `moveTo`).
    if (moved) { Object.assign(this, moved); this.#hasRecord = this.recoveryVersion !== null; }
  }

  get readOnly() { return isReadOnly(this.kind); }

  /** What shows a file that is not text (Viewer.svelte): its text here is empty. */
  get viewer() { return viewerOf(this.kind); }

  /** The text is never typed in here: a log, or a document from the web. */
  get fixed() { return this.readOnly || !!this.link; }

  get dirty() { return this.version !== this.savedVersion; }

  /**
   * The text is fixed while something decides its fate. The editor drops text changes to a frozen
   * document and is read-only on it (editor.js, Pane.svelte), and saves already queued are void:
   * whoever froze it saves what has to be saved.
   */
  get frozen() { return this.windowFrozen || this.held; }

  #invoke(cmd, args) { return this.#platform.invoke(cmd, args); }

  /** Runs `op` after every operation already queued for this document. */
  queue(op) {
    const run = this.#chain.then(() => (this.#movedAway ? undefined : op()));
    // The chain only orders operations; each caller still receives its own failure through `run`.
    this.#chain = run.then(() => {}, () => {});
    return run;
  }

  /** Resolves once nothing is queued for this document. */
  async idle() {
    let last;
    do { last = this.#chain; await last; } while (last !== this.#chain);
  }

  /** A transaction changed the text. Selection, scrolling and mode changes never get here. */
  edited(text) {
    this.text = text;
    this.version++;
    this.#scheduleRecovery();
    if (this.path && !this.conflict && !this.frozen) this.#scheduleAutosave();
  }

  #scheduleAutosave() {
    clearTimeout(this.#autosaveTimer);
    this.#autosaveTimer = setTimeout(() => this.save().catch(this.#notify), AUTOSAVE_DELAY);
  }

  #scheduleRecovery() {
    if (!this.#hasRecord) { this.#hasRecord = true; this.writeRecovery().catch(this.#notify); return; }
    clearTimeout(this.#recoveryIdle);
    this.#recoveryIdle = setTimeout(() => this.writeRecovery().catch(this.#notify), RECOVERY_IDLE);
    this.#recoveryMax ??= setTimeout(() => this.writeRecovery().catch(this.#notify), RECOVERY_MAX);
  }

  #clearRecoveryTimers() {
    clearTimeout(this.#recoveryIdle);
    clearTimeout(this.#recoveryMax);
    this.#recoveryIdle = this.#recoveryMax = null;
  }

  #record(savingAs = null) {
    return {
      docId: this.docId, tabId: this.tabId, windowLabel: this.#windowLabel, path: this.path, origin: this.origin, kind: this.kind,
      baselineHash: this.baseline?.hash ?? null, savingAs, text: this.text, version: this.version, time: Date.now(),
    };
  }

  writeRecovery() {
    this.#clearRecoveryTimers();
    return this.queue(async () => {
      if (!this.dirty) return;
      const record = this.#record();
      await this.#invoke('write_recovery', { record });
      this.recoveryVersion = record.version;
    });
  }

  /** After the disk holds `version`: the recovery record up to it is no longer needed. */
  async #forgetRecovery(version) {
    if (this.recoveryVersion !== null) {
      await this.#invoke('delete_recovery', { docId: this.docId, version });
      if (this.recoveryVersion <= version) this.recoveryVersion = null;
    }
    if (!this.dirty) { this.#hasRecord = false; this.#clearRecoveryTimers(); }
  }

  /**
   * Runs `store(encoding)`, and again with the encoding the user chooses when the file's own lacks
   * some of the characters. Resolves to `{ encoding, result }`, or to null when they choose none.
   */
  async storing(store) {
    let { encoding } = this;
    for (;;) {
      try {
        return { encoding, result: await store(encoding) };
      } catch (error) {
        if (error?.code !== 'unencodable') throw error;
        encoding = await this.#chooseEncoding(this, error.encodings);
        if (!encoding) return null;
      }
    }
  }

  /** Writes the text over the file. `expected` is the baseline the disk must still match. */
  async #write(expected) {
    const { version, text, path, lineEnding } = this;
    this.saving = true;
    try {
      const stored = await this.storing((encoding) => this.#invoke('write_document', { path, text, lineEnding, encoding, expected }));
      if (!stored) { this.#unencoded = version; return 'cancelled'; }
      this.encoding = stored.encoding;
      this.baseline = stored.result.baseline;
      this.savedVersion = version;
      this.conflict = null;
      this.missing = false;
      this.savedAt = Date.now();
      this.#onSaved();
      // Typed while "keep mine" was writing: the conflict held those edits' autosave back.
      this.#resumeAutosave();
    } catch (error) {
      if (error?.code !== 'conflict') throw error;
      // Someone else changed the file: stop saving on our own and let the user choose.
      clearTimeout(this.#autosaveTimer);
      this.conflict = { disk: error.disk ?? null };
      return 'conflict';
    } finally {
      this.saving = false;
    }
    await this.#forgetRecovery(version);
    return 'saved';
  }

  /** Saves to the document's file, also when that was deleted. Skipped when a discard or reload came after it was asked for. */
  save() {
    clearTimeout(this.#autosaveTimer);
    const generation = this.saveGeneration;
    return this.queue(() => {
      if (generation !== this.saveGeneration || !(this.dirty || this.missing)) return 'skipped';
      return this.#write(this.baseline);
    });
  }

  /** "Keep mine" in a conflict: overwrite whatever is on disk. */
  overwrite() {
    clearTimeout(this.#autosaveTimer);
    return this.queue(() => this.#write(null));
  }

  saveAs(path) {
    clearTimeout(this.#autosaveTimer);
    // What the user agreed to replace is what is there now, not what is there after the queue. The
    // save takes its place in the queue at once, so nothing asked for later runs before it.
    const target = this.#invoke('stat_document', { path });
    target.catch(() => {}); // Reported by the await below, which may start after it fails.
    return this.queue(async () => {
      const expected = (await target) ?? 'absent';
      if (this.path && this.dirty) {
        // A crash during the write must not put this text back over the old file.
        const record = this.#record(path);
        await this.#invoke('write_recovery', { record });
        this.recoveryVersion = record.version;
        this.#hasRecord = true;
      }
      const { version, text } = this;
      const stored = await this.storing((encoding) => this.#invoke('save_as', {
        fromKey: this.key, path, windowLabel: this.#windowLabel, tabId: this.tabId, text, lineEnding: this.lineEnding, encoding, expected,
      }));
      if (!stored) { this.#unencoded = version; return 'cancelled'; }
      const { key, baseline } = stored.result;
      this.encoding = stored.encoding;
      const previous = this.path;
      this.path = path;
      this.kind = kindOf(path, text);
      this.key = key;
      this.baseline = baseline;
      this.origin = 'file';
      this.link = null;
      this.page = null;
      this.recoveredFrom = null;
      this.savedVersion = version;
      this.conflict = null;
      this.missing = false;
      this.savedAt = Date.now();
      this.#onSaved();
      // Typed while the file was being created: those edits now have a file to go to.
      this.#resumeAutosave();
      if (previous && previous !== path) await this.#invoke('unwatch', { path: previous, windowLabel: this.#windowLabel });
      await this.#invoke('watch', { path, windowLabel: this.#windowLabel });
      await this.#invoke('add_recent_file', { path });
      await this.#forgetRecovery(version);
      return 'saved';
    });
  }

  #replace({ text, lineEnding, encoding, baseline, tail }) {
    this.encoding = encoding;
    this.tail = tail;
    this.text = text;
    this.kind = kindOf(this.path, text);
    this.version++;
    this.savedVersion = this.version;
    this.lineEnding = lineEnding;
    this.baseline = baseline;
    this.conflict = null;
    this.#onReplace(this);
  }

  /**
   * Reads the page from the web, or reads it again. Not on the chain: the network can take its
   * time, and closing the tab or the window does not wait for it.
   */
  async load() {
    const request = ++this.#request;
    this.page = 'loading';
    try {
      const { text, source } = await this.#invoke('fetch_page', { url: this.link });
      if (request !== this.#request) return;
      this.link = source;
      this.text = text;
      this.kind = webKind(source, text);
      this.savedVersion = ++this.version;
      this.page = 'ready';
      this.#onReplace(this);
    } catch (error) {
      if (request === this.#request) this.page = { error };
    }
  }

  /** Throws away unsaved edits and reads the file again; saves still waiting are dropped. Workbench.reload holds the document. */
  reload() {
    this.#stopSaves();
    return this.queue(async () => {
      const known = { hash: this.baseline.hash, encoding: this.encoding };
      this.#replace(await this.#invoke('read_document', { path: this.path, known }));
      await this.#forgetRecovery(this.version);
    });
  }

  /**
   * The file changed on disk. A clean document follows it; a dirty one finds out when it saves.
   * `baseline` is null when the file was deleted: the text stays, and the next save meets a conflict.
   */
  externalChange(baseline) {
    // A log can change faster than it is read; one look at the newest state covers all of them.
    const waiting = this.#pendingChange !== undefined;
    this.#pendingChange = baseline;
    if (waiting) return this.idle();
    return this.queue(async () => {
      const baseline = this.#pendingChange;
      this.#pendingChange = undefined;
      this.missing = baseline === null;
      if (baseline === null || this.baseline?.hash === baseline.hash || this.dirty) return;
      const version = this.version;
      const loaded = await this.#invoke('read_document', { path: this.path });
      // Typed while the file was read: keep it; the next save meets the outside change as a conflict.
      if (this.version !== version) return;
      this.#replace(loaded);
    });
  }

  /** "Don't save" was confirmed: forget the edits for good. */
  discard() {
    this.saveGeneration++;
    clearTimeout(this.#autosaveTimer);
    // A recovery write that fired during the delete would bring the draft back.
    this.#clearRecoveryTimers();
    return this.queue(async () => {
      if (this.recoveryVersion !== null) await this.#invoke('delete_recovery', { docId: this.docId, version: this.version });
      this.recoveryVersion = null;
      this.#hasRecord = false;
    });
  }

  /**
   * The window is closing (contract.md §5): a file saves, untitled text goes to Recovered.
   * Resolves to true when the work is safe.
   */
  preserve(suggestedName) {
    return this.queue(async () => {
      if (!this.dirty) return true;
      if (this.path) return (await this.#write(this.baseline)) === 'saved';
      const version = this.version;
      await this.#invoke('preserve_draft', { docId: this.docId, suggestedName, text: this.text });
      if (this.recoveryVersion !== null) await this.#invoke('delete_recovery', { docId: this.docId, version });
      this.recoveryVersion = null;
      // Clean only when both are done: until then the draft counts as unsaved, so a failure keeps
      // its recovery going and closing again finishes the job.
      this.savedVersion = version;
      this.#hasRecord = false;
      this.#clearRecoveryTimers();
      return true;
    });
  }

  /** The tab is gone: give up the file and the recovery record. */
  close() {
    clearTimeout(this.#autosaveTimer);
    this.#clearRecoveryTimers();
    this.saveGeneration++;
    this.#request++;
    return this.queue(async () => {
      // The step that can fail on its own goes first, so a failure leaves the tab fully open.
      if (this.recoveryVersion !== null) await this.#invoke('delete_recovery', { docId: this.docId, version: this.version });
      this.recoveryVersion = null;
      if (this.path) await this.#invoke('unwatch', { path: this.path, windowLabel: this.#windowLabel });
      if (this.key) await this.#invoke('release', { key: this.key, windowLabel: this.#windowLabel, tabId: this.tabId });
    });
  }

  /**
   * Hands the document to another window. `send` gets everything that window needs and resolves
   * once the document is in place there; until then it stays whole here, and a failure leaves it so.
   * It takes its turn like any other operation, so no save or reload overlaps the move.
   */
  moveTo(send) {
    return this.queue(async () => {
      const { docId, tabId, text, version, savedVersion, origin, kind, path, key, lineEnding, encoding, tail, baseline, conflict, missing, savedAt, recoveredFrom, recoveryVersion, link } = this;
      // A page still on its way is read there.
      const page = link && (this.page === 'ready' ? 'ready' : 'unread');
      await send({ docId, tabId, text, moved: { version, savedVersion, origin, kind, path, key, lineEnding, encoding, tail, baseline, conflict, missing, savedAt, recoveredFrom, recoveryVersion, link, page } });
      this.#movedAway = true;
      this.#request++;
      this.#stopSaves();
      this.#clearRecoveryTimers();
    });
  }

  #resumeAutosave() {
    if (this.path && this.dirty && !this.conflict && !this.frozen && this.version !== this.#unencoded) this.#scheduleAutosave();
  }

  /** Back to work after a close, reload or quit that did not go through. */
  #resume() {
    if (this.frozen) return;
    this.#resumeAutosave();
    // "Don't save" stops recovery writes; if the document stays after all, they start again.
    if (this.dirty && this.recoveryVersion !== this.version) this.#scheduleRecovery();
  }

  #stopSaves() {
    this.saveGeneration++;
    clearTimeout(this.#autosaveTimer);
  }

  freeze() { this.windowFrozen = true; this.#stopSaves(); }

  unfreeze() { this.windowFrozen = false; this.#resume(); }

  hold() { this.held = true; this.#stopSaves(); }

  release() { this.held = false; this.#resume(); }
}
