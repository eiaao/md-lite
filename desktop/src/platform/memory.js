// In-memory stand-in for the Rust side (contract.md), for the browser preview and the tests.
// It keeps files, ownership, recovery records, preferences and the close/quit coordinator the
// way the native side does, and lets a test hold any command to prove the order of operations.

import { kindOfName, viewerOf } from '../lib/fileTypes.js';
import { fold } from '../lib/folder.svelte.js';

const MAX_SIZE = 5_000_000;

function fail(code, extra = {}) {
  return Object.assign({ code, message: code }, extra);
}

function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0') + text.length.toString(16);
}

function normalize(path) {
  const parts = [];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part !== '') parts.push(part);
  }
  return '/' + parts.join('/');
}

function dirname(path) { return path.replace(/\/[^/]*$/, '') || '/'; }

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

export function createMemoryPlatform({ windowLabel = 'doc-memory', files = {}, prefs = {}, recent = [], recentFolders = [], session = null, recovery = [], peer = null, adopt = null } = {}) {
  // What the native side shares between windows; `peer` is the platform of another window.
  const core = peer?.core ?? { clock: 1, ids: 1, disk: new Map(), registry: new Map(), records: new Map(), windows: new Map(), moves: new Map(), openWindow: null,
    recent: { rev: 1, files: [...recent], folders: [...recentFolders], favorites: [] }, folderTabs: new Map(), versions: new Map() };
  const { disk, registry, records } = core;
  for (const record of recovery) records.set(record.docId, record);
  const watchers = new Map();
  const listeners = new Map();
  const positions = new Map();
  const holds = new Map();
  const failures = new Map();
  let dropHandlers = null;
  const waiting = new Map();
  let prefState = { rev: 1, values: { ...prefs } };
  const own = { layout: { seq: -1, snapshot: session } };
  let lifecycleId = 0;
  let quitting = false;

  const state = {
    calls: [],
    replies: [],
    closed: false,
    quit: false,
    pendingOpens: [],
    floating: false,
    /** What `window_under_pointer` answers. */
    underPointer: null,
    /** What Git answers: `git_status` as is, `git_lines` as a function of its arguments. */
    gitStatus: null,
    gitLines: () => ({ tracked: false, changes: null }),
    /** What `fetch_page` finds, by address. */
    pages: new Map(),
    fullscreen: false,
    /** What the updater finds: `{ version, installable }`. */
    update: { version: null, installable: false },
    justUpdated: false,
  };

  function put(path, text, { lineEnding = 'lf', encoding = 'utf-8', data = null } = {}) {
    const old = disk.get(path);
    disk.set(path, { text, lineEnding, encoding, data, mtime: core.clock++, fileId: old?.fileId ?? core.ids++ });
  }
  for (const [path, text] of Object.entries(files)) put(path, text);

  const baseline = (file) => ({ fileId: String(file.fileId), size: file.text.length || (file.data?.length ?? 0), mtimeNs: String(file.mtime), hash: hash(file.text + (file.data ?? '')) });
  const matches = (file, expected) => file && (
    (String(file.fileId) === expected.fileId && file.text.length === expected.size && String(file.mtime) === expected.mtimeNs) || hash(file.text) === expected.hash);

  function emit(event, payload) {
    for (const handler of listeners.get(event) ?? []) handler({ event, payload });
  }

  core.windows.set(windowLabel, Object.assign(own, { emit, watchers }));

  /** Tells every window that shows the file. */
  function fileChanged(path) {
    const file = disk.get(path);
    for (const window of core.windows.values()) if (window.watchers.has(path)) window.emit('file-changed', { path, baseline: file ? baseline(file) : null });
  }

  function openWindow(options) {
    if (!core.openWindow) throw fail('io', { message: 'The browser preview has a single window.' });
    core.openWindow(options);
  }

  /** Of the encodings the tests use, only GBK lacks characters: here, those beyond the first plane. */
  function checkEncoding(text, encoding) {
    if (encoding === 'gbk' && /[\u{10000}-\u{10ffff}]/u.test(text)) throw fail('unencodable', { encodings: ['utf-8', 'gb18030'] });
  }

  function check(path, expected) {
    const file = disk.get(path);
    if (expected === 'absent') { if (file) throw fail('conflict', { disk: baseline(file) }); return; }
    if (expected === null) return;
    if (!matches(file, expected)) throw fail('conflict', { disk: file ? baseline(file) : null });
  }

  function changeRecent(change) {
    core.recent = { ...core.recent, rev: core.recent.rev + 1, ...change };
    for (const window of core.windows.values()) window.emit('recent-changed', core.recent);
    return core.recent;
  }
  const inFront = (path, list, limit) => [path, ...list.filter((item) => item !== path)].slice(0, limit);
  const addRecent = (path) => changeRecent({ files: inFront(path, core.recent.files, 12) });

  function classify(record) {
    if (!record.path) return 'restore-untitled';
    const file = disk.get(record.path);
    if (file && file.text === record.text) return 'discard';
    if (record.savingAs && disk.has(record.savingAs)) return 'restore-as-copy';
    if (file && hash(file.text) === record.baselineHash && !record.savingAs) return 'restore-to-path';
    return 'restore-as-copy';
  }

  const linesWith = (files, test) => files.flatMap((path) => (disk.get(path)?.text ?? '').split('\n').flatMap((text, line) => (test(text) ? [{ path, line, text: text.trim() }] : [])));

  function freeName(name) {
    let n = 1;
    while (disk.has(name(n))) n++;
    return name(n);
  }

  /** As folder.rs: only the parts the tests and the preview need of its rules. */
  function tree(folder, { allFiles, showHidden }) {
    const root = { children: new Map() };
    for (const path of disk.keys()) {
      if (!path.startsWith(folder + '/')) continue;
      const parts = path.slice(folder.length + 1).split('/');
      if (!showHidden && parts.some((part) => part.startsWith('.'))) continue;
      const file = disk.get(path);
      const open = kindOfName(path) || (!file.data && !/\.(exe|odt)$/i.test(path)) ? 'reader' : /\.exe$/i.test(path) ? 'reveal' : 'system';
      if (!allFiles && (open !== 'reader' || parts.slice(0, -1).includes('build'))) continue;
      let node = root;
      let at = folder;
      parts.forEach((name, i) => {
        at += '/' + name;
        if (!node.children.has(name)) node.children.set(name, i < parts.length - 1 ? { name, path: at, children: new Map() } : { name, path: at, open });
        node = node.children.get(name);
      });
    }
    const list = (node) => [...node.children.values()]
      .sort((a, b) => (!a.children === !b.children ? a.name.localeCompare(b.name, 'en', { numeric: true }) : a.children ? -1 : 1))
      .map((item) => (item.children ? { ...item, children: list(item) } : item));
    return list(root);
  }

  /** Sends a lifecycle event to the window and resolves with its reply. */
  function lifecycle(kind) {
    const id = ++lifecycleId;
    waiting.set(id, deferred());
    emit('lifecycle', { kind, id });
    return waiting.get(id).promise;
  }

  function releaseWindow() {
    for (const [key, entry] of registry) if (entry.windowLabel === windowLabel) registry.delete(key);
  }

  const commands = {
    claim_open({ path, windowLabel: label, tabId, requestId }) {
      const key = normalize(path);
      const entry = registry.get(key);
      if (entry?.state === 'owned') return { status: 'owned', windowLabel: entry.windowLabel, tabId: entry.tabId };
      if (entry) return { status: 'busy' };
      registry.set(key, { state: 'opening', requestId, windowLabel: label, tabId });
      return { status: 'claimed', key };
    },
    commit_open({ key, requestId }) {
      const entry = registry.get(key);
      if (entry?.state !== 'opening' || entry.requestId !== requestId) throw fail('stale');
      registry.set(key, { state: 'owned', windowLabel: entry.windowLabel, tabId: entry.tabId });
    },
    cancel_open({ key, requestId }) {
      const entry = registry.get(key);
      if (entry?.state === 'opening' && entry.requestId === requestId) registry.delete(key);
    },
    release({ key, windowLabel: label, tabId }) {
      const entry = registry.get(key);
      if (entry?.state === 'owned' && entry.windowLabel === label && entry.tabId === tabId) registry.delete(key);
    },
    transfer_owner({ key, fromLabel, toLabel, tabId }) {
      const entry = registry.get(key);
      if (entry?.state !== 'owned' || entry.windowLabel !== fromLabel || entry.tabId !== tabId) throw fail('stale');
      registry.set(key, { ...entry, windowLabel: toLabel });
    },
    read_document({ path }) {
      const file = disk.get(path);
      if (file && viewerOf(kindOfName(path))) return { text: '', lineEnding: 'lf', encoding: 'utf-8', baseline: baseline(file), size: baseline(file).size, tail: null };
      if (!file || file.data) throw fail(file ? 'not-text' : 'not-found');
      if (file.text.length > MAX_SIZE) throw fail('too-large');
      if (/[\u0000-\u0008\u000e-\u001a]/.test(file.text)) throw fail('not-text');
      return { text: file.text, lineEnding: file.lineEnding, encoding: file.encoding, baseline: baseline(file), size: file.text.length, tail: null };
    },
    read_text({ path }) { return this.read_document({ path }).text; },
    write_document({ path, text, lineEnding, encoding, expected }) {
      checkEncoding(text, encoding);
      check(path, expected);
      put(path, text, { lineEnding, encoding });
      return { baseline: baseline(disk.get(path)) };
    },
    save_as({ fromKey, path, windowLabel: label, tabId, text, lineEnding, encoding, expected }) {
      checkEncoding(text, encoding);
      const key = normalize(path);
      const entry = registry.get(key);
      if (entry && !(entry.state === 'owned' && entry.tabId === tabId)) throw fail(entry.state === 'owned' ? 'owned' : 'busy');
      check(path, expected);
      put(path, text, { lineEnding, encoding });
      if (fromKey && fromKey !== key) registry.delete(fromKey);
      registry.set(key, { state: 'owned', windowLabel: label, tabId });
      return { key, baseline: baseline(disk.get(path)) };
    },
    stat_document({ path }) {
      const file = disk.get(path);
      return file ? baseline(file) : null;
    },
    watch({ path, windowLabel: label }) { watchers.set(path, label); },
    unwatch({ path }) { watchers.delete(path); },
    write_recovery({ record }) { records.set(record.docId, structuredClone(record)); },
    delete_recovery({ docId, version }) {
      const record = records.get(docId);
      if (record && record.version <= version) records.delete(docId);
    },
    preserve_draft({ docId, suggestedName, text }) {
      const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ').replace(/:/g, '-');
      let path = `/memory/Recovered/${suggestedName} ${stamp} ${docId.slice(0, 8)}.md`;
      for (let n = 2; disk.has(path); n++) path = path.replace(/( \d+)?\.md$/, ` ${n}.md`);
      put(path, text);
      addRecent(path);
      return { path };
    },
    take_recovery() { return [...records.values()].map((record) => ({ record, disposition: classify(record) })); },
    report_layout({ seq, snapshot }) {
      if (seq > own.layout.seq) own.layout = { seq, snapshot: structuredClone(snapshot) };
    },
    get_window_init() {
      const entries = commands.take_recovery();
      for (const entry of entries) if (entry.disposition === 'discard') records.delete(entry.record.docId);
      const pendingOpens = state.pendingOpens.splice(0);
      return { snapshot: own.layout.snapshot, recovery: entries.filter((entry) => entry.disposition !== 'discard'), pendingOpens, prefs: prefState, adopt };
    },
    get_prefs() { return prefState; },
    update_prefs({ patch }) {
      const values = { ...prefState.values, ...patch };
      for (const [key, value] of Object.entries(patch)) if (value === null) delete values[key];
      prefState = { rev: prefState.rev + 1, values };
      emit('prefs-changed', prefState);
      return prefState;
    },
    add_recent_file({ path }) { return addRecent(path); },
    get_recent_files() { return core.recent; },
    add_recent_folder({ path }) { return changeRecent({ folders: inFront(path, core.recent.folders, 10) }); },
    remove_recent_folder({ path }) { return changeRecent({ folders: core.recent.folders.filter((item) => item !== path) }); },
    clear_recent_folders() { return changeRecent({ folders: [] }); },
    remember_folder_tabs({ path, snapshot }) {
      core.folderTabs.set(path, structuredClone(snapshot));
      for (const folder of core.folderTabs.keys()) if (!core.recent.folders.includes(folder)) core.folderTabs.delete(folder);
    },
    folder_tabs({ path }) { return (core.recent.folders.includes(path) && core.folderTabs.get(path)) || null; },
    remove_recent_file({ path }) { return changeRecent({ files: core.recent.files.filter((item) => item !== path) }); },
    clear_recent_files() { return changeRecent({ files: [] }); },
    toggle_favorite({ path }) {
      const { favorites } = core.recent;
      return changeRecent({ favorites: favorites.includes(path) ? favorites.filter((item) => item !== path) : [...favorites, path] });
    },
    other_windows({ windowLabel: label }) {
      return [...core.windows].filter(([other, window]) => other !== label && window.layout.snapshot).map(([other, window]) => ({ windowLabel: other, snapshot: window.layout.snapshot }));
    },
    close_tab_in({ windowLabel: label, tabId }) { core.windows.get(label).emit('close-tab', { tabId }); },
    search_files({ files, query }) { return linesWith(files, (line) => fold(line).includes(fold(query.trim()))); },
    find_mentions({ path, files, beside }) {
      const name = path.split('/').pop().replace(/\.[^.]+$/, '').toLowerCase();
      const others = beside ? [...files, ...[...disk.keys()].filter((item) => dirname(item) === dirname(path))] : files;
      return linesWith(others.filter((item) => item !== path && kindOfName(item) === 'markdown'), (line) => new RegExp(`\\[\\[(.*/)?${name}(\\.md)?[\\]#|]|[(/]${name}\\.md[)#]`, 'i').test(line));
    },
    first_file({ paths }) { return paths.find((path) => disk.has(normalize(path))) ?? null; },
    create_note({ path, text }) {
      if (disk.has(path)) throw fail('already-exists');
      put(path, text);
    },
    duplicate_file({ path, word, text }) {
      const [, stem, extension] = /^(.*?)(\.[^./]+)?$/.exec(path);
      const copy = freeName((n) => `${stem} ${word}${n > 1 ? ` ${n}` : ''}${extension ?? ''}`);
      put(copy, text ?? disk.get(path).text);
      return copy;
    },
    copy_file({ from, to }) { const { text, ...options } = disk.get(from); put(to, text, options); fileChanged(to); },
    picture_png({ path }) { throw fail('io', { message: path }); },
    save_image({ docPath, extension, data }) {
      const path = freeName((n) => `${dirname(docPath)}/assets/pasted${n > 1 ? `-${n}` : ''}.${extension}`);
      put(path, '', { data: `data:image/${extension};base64,${data}` });
      return path.slice(dirname(docPath).length + 1);
    },
    add_image({ docPath, image }) {
      const folder = `${dirname(docPath)}/`;
      if (image.startsWith(folder)) return image.slice(folder.length);
      put(`${folder}assets/${image.split('/').pop()}`, '', { data: disk.get(image)?.data });
      return `assets/${image.split('/').pop()}`;
    },
    file_versions({ path }) { return (core.versions.get(path) ?? []).map(({ time }) => ({ time })); },
    version_text({ path, time }) { return core.versions.get(path).find((version) => version.time === time).text; },
    keep_version({ path, text }) { core.versions.set(path, [{ time: Date.now(), text }, ...(core.versions.get(path) ?? [])]); },
    find_folder({ path }) {
      const folder = normalize(path);
      if (!commands.is_dir({ path })) return { path: null, windowLabel: null };
      const shown = [...core.windows].find(([, window]) => window.layout.snapshot?.workspace === folder);
      return { path: folder, windowLabel: shown?.[0] ?? null };
    },
    remember_position({ path, offset }) { if (offset > 0) positions.set(path, offset); else positions.delete(path); },
    get_position({ path }) { return positions.get(path) ?? null; },
    open_external({ url }) { window.open(url, '_blank', 'noopener'); },
    reveal_in_folder() {},
    open_with_system() {},
    set_title({ title }) { document.title = title; },
    focus_window({ windowLabel: label, tabId, line }) { state.focused = label; if (tabId) core.windows.get(label)?.emit('show-tab', { tabId, line: line ?? null }); },
    open_window({ snapshot }) { openWindow({ session: snapshot }); },
    close_window() { requestClose(); },
    set_floating({ floating }) { state.floating = floating; },
    async move_tab({ toLabel, snapshot, payload }) {
      const id = String(core.ids++);
      const answer = deferred();
      core.moves.set(id, answer);
      const adoption = { id, payload: JSON.parse(JSON.stringify(payload)) };
      if (toLabel) core.windows.get(toLabel).emit('adopt-tab', adoption);
      else openWindow({ session: snapshot, adopt: adoption });
      const error = await answer.promise;
      if (error) throw fail('io', { message: error });
    },
    adopt_reply({ id, error }) { core.moves.get(id).resolve(error); },
    window_under_pointer() { return state.underPointer; },
    app_version() { return '0.4.2'; },
    resolve_asset({ docPath, src }) {
      const clean = decodeURIComponent(src.split(/[?#]/)[0]);
      const path = normalize(/^\//.test(clean) ? clean : dirname(docPath) + '/' + clean);
      // As in Rust: images only.
      if (!/\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(path)) throw fail('not-an-image', { message: path });
      return path;
    },
    scan_folder({ path, filter }) {
      if (!commands.is_dir({ path })) throw fail('not-a-folder', { message: path });
      return tree(normalize(path), filter);
    },
    async fetch_page({ url }) {
      if (!state.pages.has(url)) throw fail('http-status', { message: '404' });
      return { text: state.pages.get(url), source: url };
    },
    update_installable() { return state.update.installable; },
    ready_update() { return null; },
    download_update() {
      emit('update-progress', { fraction: 0.5 });
      emit('update-ready', { version: state.update.version });
      return state.update.version;
    },
    just_updated() { return state.justUpdated; },
    list_terminals() { return [{ id: 'wt', name: 'Windows Terminal' }, { id: 'cmd', name: 'CMD' }]; },
    open_terminal() {},
    run_script() {},
    stop_run({ id }) { emit('run-ended', { id, status: 1 }); },
    set_fullscreen({ fullscreen }) { state.fullscreen = fullscreen; },
    /** Keeps what would be printed, for the tests to look at. */
    print_pdf({ path }) { put(path, '', { data: document.getElementById('print').outerHTML }); },
    git_status() { return state.gitStatus; },
    git_lines(args) { return state.gitLines(args); },
    is_dir({ path }) {
      const folder = normalize(path);
      return [...disk.keys()].some((item) => item.startsWith(folder + '/'));
    },
    request_quit({ reason } = {}) {
      if (quitting) return;
      quitting = true;
      (async () => {
        const prepared = await lifecycle('quit-prepare');
        if (!prepared.ok) { quitting = false; emit('lifecycle', { kind: 'quit-abort', id: ++lifecycleId }); return; }
        commands.report_layout({ seq: prepared.seq, snapshot: prepared.snapshot });
        await lifecycle('quit-commit');
        releaseWindow();
        state.quit = reason ?? true;
      })();
    },
    lifecycle_reply({ id, reply: answer }) {
      if (!waiting.has(id)) throw fail('stale');
      state.replies.push({ id, ...answer });
      waiting.get(id).resolve(answer);
    },
  };

  async function invoke(cmd, args = {}) {
    state.calls.push({ cmd, args });
    const hold = holds.get(cmd);
    if (hold) await hold.promise;
    const failure = failures.get(cmd);
    if (failure) { failures.delete(cmd); throw failure; }
    if (!commands[cmd]) throw fail('unknown-command', { message: cmd });
    const result = commands[cmd](args);
    return structuredClone((result instanceof Promise ? await result : result) ?? null);
  }

  /** The title bar's close button. Resolves with the window's reply. */
  async function requestClose() {
    const answer = await lifecycle('close-window');
    if (answer.ok) {
      releaseWindow();
      core.windows.delete(windowLabel);
      commands.report_layout({ seq: answer.seq, snapshot: answer.snapshot });
      state.closed = true;
    }
    return answer;
  }

  return {
    core,
    windowLabel,
    windows: true,
    invoke,
    async listen(event, handler) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(handler);
      return () => listeners.get(event).delete(handler);
    },

    async openDialog() {
      const path = window.prompt('Open', '/memory/');
      return path ? [path] : [];
    },
    async saveDialog(defaultName) {
      const name = window.prompt('Save as', defaultName);
      if (!name) return null;
      return name.startsWith('/') ? name : '/memory/' + name;
    },
    async folderDialog() {
      const path = window.prompt('Open folder', '/memory');
      return path || null;
    },
    async ask3(message, detail, labels) {
      if (window.confirm(`${message}\n\n${detail}\n\nOK = ${labels.yes}`)) return 'yes';
      return window.confirm(labels.no + '?') ? 'no' : 'cancel';
    },
    async confirm(text) { return window.confirm(text); },
    async message(text) { window.alert(text); },
    assetURL(path) { return disk.get(path)?.data ?? null; },
    onDrop(handlers) {
      dropHandlers = handlers;
      window.addEventListener('dragover', (event) => { event.preventDefault(); handlers.over({ x: event.clientX, y: event.clientY }); });
      window.addEventListener('dragleave', (event) => { if (!event.relatedTarget) handlers.leave(); });
      window.addEventListener('drop', async (event) => {
        event.preventDefault();
        const paths = [];
        for (const file of event.dataTransfer?.files ?? []) {
          const path = '/memory/' + file.name;
          put(path, await file.text());
          paths.push(path);
        }
        if (paths.length) handlers.drop(paths, { x: event.clientX, y: event.clientY });
      });
    },

    // ------------------------------------------------ test and preview controls

    state,
    /** Calls to `cmd` wait until `resume(cmd)`. */
    hold(cmd) { holds.set(cmd, deferred()); },
    resume(cmd) { holds.get(cmd)?.resolve(); holds.delete(cmd); },
    /** The next call to `cmd` rejects with `{ code }`. */
    failNext(cmd, code, extra) { failures.set(cmd, fail(code, extra)); },
    /** A native drop of these paths (files or folders), as Tauri reports it; in the middle unless told. */
    drop(paths, point = { x: window.innerWidth * 0.6, y: window.innerHeight / 2 }) { dropHandlers.drop(paths, point); },
    dragOver(point) { dropHandlers.over(point); },
    file(path) { return disk.get(path) ?? null; },
    files() { return [...disk.keys()]; },
    writeFile(path, text, options) { put(path, text, options); },
    /** Another program changed the file. */
    externalWrite(path, text) {
      put(path, text);
      fileChanged(path);
    },
    /** Another program deleted the file. */
    externalDelete(path) {
      disk.delete(path);
      fileChanged(path);
    },
    owner(path) { return registry.get(normalize(path)) ?? null; },
    recovery(docId) { return records.get(docId) ?? null; },
    recoveryRecords() { return [...records.values()]; },
    session() { return own.layout; },
    emit,
    lifecycle,
    /** quit-abort and close-abort expect no reply. */
    abort(kind, extra = {}) {
      if (kind === 'close-abort') emit('close-abort', { id: ++lifecycleId, ...extra });
      else emit('lifecycle', { kind, id: ++lifecycleId, ...extra });
    },
    requestClose,
  };
}
