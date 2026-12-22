// One pane on screen: a CodeMirror view and a reader shared by the pane's tabs.
// Each tab keeps its own editor state, mode and scroll; showing a tab swaps them in.

import { createEditor, serializeState } from '../editor.js';
import { outlineOf, renderFile, renderMarkdown, renderDiagrams } from '../render.js';
import { allowedMode } from './fileTypes.js';
import { blockMarks } from './lineChanges.svelte.js';
import { t } from '../i18n.svelte.js';

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
let systemDark = $state(darkQuery.matches);
darkQuery.addEventListener('change', () => { systemDark = darkQuery.matches; });

export function isDark(theme) { return theme === 'dark' || (theme === 'system' && systemDark); }

/** Marks this pane's find hit in the highlight all panes share (styles.css names it once). */
function setHighlight(range, previous) {
  const highlight = CSS.highlights.get('find') ?? new Highlight();
  if (previous) highlight.delete(previous);
  if (range) highlight.add(range);
  if (highlight.size) CSS.highlights.set('find', highlight); else CSS.highlights.delete('find');
}

export class PaneView {
  currentHeading = $state(null);
  progress = $state(0);
  findOpen = $state(false);
  findStatus = $state('');
  /** Bumped each time find is asked for: the box takes the focus even when it is already open. */
  findRequests = $state(0);
  shown = null;
  #renderTimer;
  #restTimer = null;
  #loading = false;
  #images = new Map();
  /** The version of the text the page shows. */
  #renderedVersion = -1;

  constructor(workbench) {
    this.wb = workbench;
  }

  get dark() { return isDark(this.wb.prefs.values.theme); }

  get tab() { return this.shown; }

  /** Called once the pane's elements exist. */
  mount({ editorHost, reader, article, marks }) {
    this.reader = reader;
    this.article = article;
    this.marksLayer = marks;
    // Images, diagrams, folds and the pane's width move the blocks the marks belong to.
    this.resized = new ResizeObserver(() => this.#markPage());
    this.resized.observe(article);
    this.editor = createEditor(editorHost, {
      onChange: (owner, update) => {
        if (!owner) return;
        owner.edited(update.state.doc.toString());
        // The state may have come from the other pane, with this callback in it.
        this.wb.panes.find((pane) => pane.view.shown?.doc === owner)?.view.textEdited();
      },
      onWiki: (owner, target) => this.wb.act(this.wb.openWikiLink(target, this.wb.tabs.find((tab) => tab.doc === owner))),
      onImage: (owner, file, insert) => this.wb.act(this.wb.pasteImage(owner, file).then(insert)),
    });
    let tracking = false;
    const onScroll = () => {
      if (tracking) return;
      tracking = true;
      requestAnimationFrame(() => { tracking = false; this.trackPosition(); });
    };
    reader.addEventListener('scroll', () => {
      onScroll();
      this.#rested();
      if (this.shown && !this.#loading) {
        this.shown.readerScroll = reader.scrollTop;
        this.shown.followsEnd = reader.scrollTop + reader.clientHeight >= reader.scrollHeight - 40;
      }
    }, { passive: true });
    let syncing = false;
    this.editor.view.scrollDOM.addEventListener('scroll', () => {
      onScroll();
      this.#rested();
      // Kept as it happens: by the time another tab is shown the editor may already be hidden.
      // Hiding the editor also scrolls it to the top; that is not the user's position.
      if (this.shown && !this.#loading && this.editor.view.scrollDOM.clientHeight) this.shown.editorScroll = this.editor.topPosition();
      if (this.shown?.mode !== 'split' || syncing) return;
      syncing = true;
      const tab = this.shown;
      requestAnimationFrame(() => {
        syncing = false;
        if (this.shown === tab && tab.mode === 'split') this.scrollReaderToLine(this.editor.topLine());
      });
    }, { passive: true });
  }

  /** The pane is closed. */
  unmount() {
    this.leave();
    this.clearFindHit();
    this.resized.disconnect();
    this.editor.destroy();
  }

  focus() { if (this.shown.mode === 'read') this.reader.focus({ preventScroll: true }); else this.editor.focus(); }

  textEdited() { if (!this.#loading) this.scheduleRender(); }

  /** Once scrolling pauses, the place is kept for the next time the file is opened. */
  #rested() {
    clearTimeout(this.#restTimer);
    this.#restTimer = setTimeout(() => { this.#rememberPlace(); this.wb.reportLayout(); }, 800);
  }

  #rememberPlace() {
    clearTimeout(this.#restTimer);
    this.#restTimer = null;
    const tab = this.shown;
    if (!tab?.doc.path || tab.doc.readOnly) return;
    const line = tab.mode === 'read' ? this.readerTopLine() : this.editor.topLine();
    this.wb.act(this.wb.invoke('remember_position', { path: tab.doc.path, offset: line }));
  }

  /** Keeps the shown tab's editor state and place, for wherever it is shown next. */
  #stash() {
    const tab = this.shown;
    if (this.#restTimer) this.#rememberPlace();
    tab.editorState = this.editor.state;
    if (tab.mode !== 'read') return;
    tab.readerScroll = this.reader.scrollTop;
    tab.readingPlace = { ...this.#place(), width: this.reader.clientWidth };
  }

  /** The block at the top of the page and how much of it has gone by; without lines, the share of the page. */
  #place() {
    const { top } = this.reader.getBoundingClientRect();
    const blocks = [...this.article.querySelectorAll('[data-line]')];
    const block = blocks.findLast((node) => node.getBoundingClientRect().top <= top) ?? blocks[0];
    if (!block) return { passed: this.reader.scrollTop / this.reader.scrollHeight };
    const box = block.getBoundingClientRect();
    return { block: blocks.indexOf(block), passed: (top - box.top) / box.height };
  }

  #returnTo({ block, passed }) {
    if (block === undefined) { this.reader.scrollTop = passed * this.reader.scrollHeight; return; }
    const box = this.article.querySelectorAll('[data-line]')[block].getBoundingClientRect();
    this.reader.scrollTop += box.top + passed * box.height - this.reader.getBoundingClientRect().top;
  }

  /** The shown tab moves to the other pane, or this pane closes. */
  leave() {
    if (!this.shown) return;
    this.#stash();
    clearTimeout(this.#renderTimer);
    this.shown = null;
  }

  /** A tab's editor state to send to another window; null when it was never edited or shown here. */
  pack(tab) {
    if (tab === this.shown) this.#stash();
    if (tab.doc.readOnly) return null;
    return tab.editorState ? serializeState(tab.editorState) : tab.savedEditor;
  }

  /** Puts a tab on screen, keeping the previous one's editor state and scroll. */
  show(tab) {
    if (tab === this.shown) return;
    if (this.shown) this.#stash();
    this.shown = tab;
    this.currentHeading = null;
    this.findOpen = false;
    this.findStatus = '';
    this.#findHit = null;
    this.#loading = true;
    tab.editorState ??= tab.savedEditor ? this.editor.revive(tab.savedEditor, tab.doc) : this.#editorStateOf(tab);
    this.editor.restore(tab.editorState, tab.mode === 'read' ? tab.lastEditMode : tab.mode);
    // Only a real position is put back: a pending "top" would undo the first scroll the user makes
    // once a hidden editor shows.
    if (tab.editorScroll) this.editor.scrollToPosition(tab.editorScroll);
    this.render({ keepScroll: false });
    const place = tab.readingPlace;
    tab.readingPlace = null;
    if (!this.#follows(tab)) {
      // In a pane of another width the same distance from the top is another part of the text.
      if (tab.mode === 'read' && tab.readerScroll && place && place.width !== this.reader.clientWidth) this.#returnTo(place);
      else this.reader.scrollTop = tab.readerScroll;
    }
    if (tab.goTo) this.goTo(tab.goTo);
    tab.goTo = null;
    this.#loading = false;
    this.trackPosition();
  }

  /** A log never shows the editor, so its text does not go there. */
  #editorStateOf(tab) { return this.editor.createState(tab.doc.readOnly ? '' : tab.doc.text, tab.doc); }

  #follows(tab) { return tab.doc.kind === 'log' && tab.followsEnd; }

  /** Saved as another kind of file: the undo history stays. */
  kindChanged() {
    this.editor.setKind(this.shown.doc.kind);
    if (this.shown.mode !== 'read') this.editor.setMode(this.shown.mode);
    this.render();
  }

  /** The document's text was replaced (reload, external change): a fresh editor state, no history. */
  documentReplaced(tab) {
    tab.editorState = null;
    tab.savedEditor = null;
    tab.fitMode();
    if (tab !== this.shown) return;
    this.#loading = true;
    tab.editorState = this.#editorStateOf(tab);
    this.editor.restore(tab.editorState, tab.mode === 'read' ? tab.lastEditMode : tab.mode);
    this.#loading = false;
    this.render();
    this.wb.act(tab.lines.catchUp());
  }

  // ---------------------------------------------------------------- rendering

  render({ keepScroll = true } = {}) {
    const tab = this.shown;
    if (!tab) return;
    clearTimeout(this.#renderTimer);
    // The page is hidden: only the outline follows the text. setMode draws the page when it shows.
    if (tab.mode === 'edit' || tab.mode === 'source') {
      tab.outline = tab.doc.kind === 'markdown' ? outlineOf(tab.doc.text, { allowRemote: tab.remote }) : [];
      return;
    }
    const scroll = this.reader.scrollTop;
    const { fragment, outline, blocked } = tab.doc.kind === 'markdown'
      ? renderMarkdown(tab.doc.text, { allowRemote: tab.remote }) : renderFile(tab.doc.text, tab.doc.kind);
    this.article.replaceChildren(fragment);
    this.#renderedVersion = tab.doc.version;
    tab.outline = outline;
    tab.blocked = blocked;
    if (this.#follows(tab)) this.reader.scrollTop = this.reader.scrollHeight;
    else if (keepScroll) this.reader.scrollTop = scroll;
    this.resolveImages();
    renderDiagrams(this.article, this.dark);
    this.#markPage();
  }

  // ---------------------------------------------------------------- Git line marks

  get #lineChanges() { return this.wb.prefs.values.lineChanges ? this.shown?.lines.result : null; }

  /** New marks, or none. Each side takes them only while it shows the text they were made from; until then it keeps its own. */
  markLines() {
    const { doc } = this.shown;
    const result = this.#lineChanges;
    // A log is never in the editor.
    if (!doc.readOnly && (!result || result.version === doc.version)) this.editor.setLineMarks(result?.changes ?? []);
    if (!result || result.version === this.#renderedVersion) this.#markPage();
  }

  /** Draws the marks beside the page: Markdown by block, plain text and logs by line; code and tables are laid out anew for reading. */
  #markPage() {
    const changes = this.#lineChanges?.changes ?? [];
    const kind = this.shown?.doc.kind;
    const places = !changes.length || !this.article.clientHeight ? [] : kind === 'markdown' ? this.#blockPlaces(changes) : kind === 'text' || kind === 'log' ? this.#linePlaces(changes) : [];
    const origin = this.marksLayer.getBoundingClientRect();
    const { left } = this.article.getBoundingClientRect();
    const x = left + parseFloat(getComputedStyle(this.article).paddingLeft) - 9 - origin.left;
    this.marksLayer.replaceChildren(...places.map(({ kind, top, bottom }) => {
      const mark = document.createElement('div');
      mark.className = `git-mark git-mark-${kind}`;
      Object.assign(mark.style, { left: `${x}px`, top: `${top - origin.top}px`, height: `${bottom - top}px` });
      return mark;
    }));
  }

  #blockPlaces(changes) {
    // A block that holds others (a list item with a list in it) has the lines before the first of them.
    const blocks = [...this.article.querySelectorAll('[data-end]')].map((node) => {
      const inner = node.querySelector('[data-end]');
      return { node, inner, start: Number(node.dataset.line), end: Math.min(Number(node.dataset.end), Number(inner?.dataset.line ?? Infinity)) };
    }).filter((block) => block.end > block.start).sort((a, b) => a.start - b.start);
    if (!blocks.length) return [];
    return blockMarks(changes, blocks).map(({ kind, block }) => {
      const { node, inner } = blocks[Math.min(block, blocks.length - 1)];
      const { top, bottom } = node.getBoundingClientRect();
      if (kind === 'deleted') { const edge = block < blocks.length ? top : bottom; return { kind, top: edge, bottom: edge }; }
      return { kind, top, bottom: inner ? inner.getBoundingClientRect().top : bottom };
    });
  }

  #linePlaces(changes) {
    // Each block of lines holds one text node (render.js, plainText).
    const starts = [];
    for (const { firstChild: node } of this.article.querySelectorAll('.plain > div')) {
      if (!node) continue;
      starts.push({ node, offset: 0 });
      for (let at = node.data.indexOf('\n') + 1; at > 0 && at < node.data.length; at = node.data.indexOf('\n', at) + 1) starts.push({ node, offset: at });
    }
    const box = (line) => {
      const { node, offset } = starts[line];
      const range = document.createRange();
      const end = node.data.indexOf('\n', offset);
      range.setStart(node, offset);
      range.setEnd(node, end < 0 ? node.data.length : end + 1);
      return range.getBoundingClientRect();
    };
    return changes.filter(() => starts.length).map(({ kind, start, end }) => {
      if (kind === 'deleted') { const edge = start < starts.length ? box(start).top : box(starts.length - 1).bottom; return { kind, top: edge, bottom: edge }; }
      return { kind, top: box(Math.min(start, starts.length - 1)).top, bottom: box(Math.min(end, starts.length) - 1).bottom };
    });
  }

  scheduleRender() {
    clearTimeout(this.#renderTimer);
    const mode = this.shown.mode;
    this.#renderTimer = setTimeout(() => this.render(), mode === 'read' ? 30 : mode === 'split' ? 140 : 280);
  }

  async resolveImages() {
    const images = [...this.article.querySelectorAll('img[data-local]')];
    const path = this.shown.doc.path;
    if (!images.length || !path) return;
    for (const image of images) {
      const source = image.dataset.local;
      try {
        // The reference as written: Rust drops ?query and #fragment and decodes %-escapes, once.
        let url = this.#images.get(path + '\n' + source);
        if (!url) {
          const absolute = await this.wb.invoke('resolve_asset', { docPath: path, src: source });
          url = this.wb.platform.assetURL(absolute);
          if (url) this.#images.set(path + '\n' + source, url);
        }
        if (url) image.src = url;
      } catch {
        // A missing image shows as a chip with its name, as before.
        image.replaceWith(Object.assign(document.createElement('span'), { className: 'image-chip', textContent: image.alt || source }));
      }
    }
  }

  showRemoteImages() {
    this.shown.remote = true;
    this.render();
  }

  // ---------------------------------------------------------------- modes and navigation

  /** Files that are not Markdown have no line numbers on the page; their text is laid out evenly. */
  readerTopLine() {
    if (this.shown.doc.kind !== 'markdown') return Math.round(this.reader.scrollTop / this.reader.scrollHeight * this.editor.view.state.doc.lines);
    const top = this.reader.getBoundingClientRect().top + 16;
    let best = 0;
    for (const node of this.article.querySelectorAll('[data-line]')) {
      if (node.getBoundingClientRect().top > top) break;
      best = Number(node.dataset.line);
    }
    return best;
  }

  scrollReaderToLine(line) {
    if (this.shown.doc.kind !== 'markdown') { this.reader.scrollTop = line / this.editor.view.state.doc.lines * this.reader.scrollHeight; return; }
    let target = null;
    for (const node of this.article.querySelectorAll('[data-line]')) {
      if (Number(node.dataset.line) > line) break;
      target = node;
    }
    if (target) this.reader.scrollTop += target.getBoundingClientRect().top - this.reader.getBoundingClientRect().top - 20;
    else this.reader.scrollTop = 0;
  }

  /** Shows a line (see `Tab.goTo`): one to look at is brought up exactly, also in files without line numbers on the page. */
  goTo({ line, exact }) {
    if (this.shown.mode !== 'read') { this.editor.scrollToLine(line, exact); return; }
    if (exact) { this.#lookAt(line); return; }
    this.scrollReaderToLine(line);
    // Within what `readerTopLine` takes for the top, or each visit would begin a block earlier.
    if (this.shown.doc.kind === 'markdown') this.reader.scrollTop += 8;
  }

  #lookAt(line) {
    const tab = this.shown;
    const scroll = () => { this.reader.scrollTop += this.#topOf(line) - this.reader.getBoundingClientRect().top - 20; };
    scroll();
    // Far parts of a long text have a guessed height until they are near the screen (styles.css,
    // .chunk): what comes into view moves the line, for a few frames.
    if (tab.doc.kind !== 'text' && tab.doc.kind !== 'log') return;
    let frames = 6;
    const follow = () => {
      if (this.shown !== tab) return;
      scroll();
      if (--frames) requestAnimationFrame(follow);
    };
    requestAnimationFrame(follow);
  }

  /** Where a line of the source begins on the page. */
  #topOf(line) {
    const { kind } = this.shown.doc;
    if (kind === 'markdown') {
      const blocks = [...this.article.querySelectorAll('[data-line]')];
      const block = blocks.findLast((node) => Number(node.dataset.line) <= line) ?? blocks[0] ?? this.article;
      const { top, height } = block.getBoundingClientRect();
      const start = Number(block.dataset.line ?? 0);
      const share = (line - start) / (Number(block.dataset.end ?? start + 1) - start);
      // A long block, such as code, is gone into.
      return height > this.reader.clientHeight / 2 ? top + Math.min(share, 1) * height : top;
    }
    if (kind === 'csv' || kind === 'tsv') return ([...this.article.querySelectorAll('tr')].at(line) ?? this.article).getBoundingClientRect().top;
    // Its first character, in the block of lines it belongs to: the ones around it may have a guessed height.
    const walker = document.createTreeWalker(this.article.querySelector('.plain, .codeblock code'), NodeFilter.SHOW_TEXT);
    let before = line;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      let at = 0;
      while (before && at < node.data.length) {
        const end = node.data.indexOf('\n', at);
        if (end < 0) break;
        before--;
        at = end + 1;
      }
      if (before || at >= node.data.length) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      return range.getBoundingClientRect().top;
    }
    return this.article.getBoundingClientRect().top;
  }

  /** Puts Markdown at the caret; from the reading view, at the line being read. */
  insert(markdown) {
    const tab = this.shown;
    if (tab.mode === 'read') this.setMode('edit');
    requestAnimationFrame(() => { if (this.shown === tab) this.editor.insert(markdown); });
  }

  /** The whole text gives way to another, as one step that can be undone. */
  replaceText(text) {
    this.editor.replace(text);
    this.render();
  }

  setMode(next) {
    const tab = this.shown;
    next = allowedMode(tab.doc.kind, next);
    // A blank tab has nothing to show in another way.
    if (next === tab.mode || tab.doc.origin === 'blank') return;
    const anchor = tab.mode === 'read' ? this.readerTopLine() : this.editor.topLine();
    const previous = tab.mode;
    tab.mode = next;
    if (next === 'edit' || next === 'source') tab.lastEditMode = next;
    if (next !== 'read') this.editor.setMode(next);
    if (next === 'read' || next === 'split') this.render();
    requestAnimationFrame(() => {
      // Another tab came on screen within the frame: this place belongs to the one that left.
      if (this.shown !== tab) return;
      if (next === 'read') {
        this.scrollReaderToLine(anchor);
        this.reader.focus({ preventScroll: true });
      } else {
        if (previous === 'read') this.editor.scrollToLine(anchor);
        if (next === 'split') this.scrollReaderToLine(this.editor.topLine());
        this.editor.focus();
      }
    });
    this.wb.reportLayout();
  }

  toggleEditing() {
    const tab = this.shown;
    if (tab.doc.kind !== 'markdown') { this.setMode(tab.mode === 'read' ? 'source' : 'read'); return; }
    this.setMode(tab.mode === 'edit' || tab.mode === 'source' ? 'read' : tab.lastEditMode);
  }

  format(action) {
    if (this.shown.doc.origin === 'blank') return;
    if (action === 'undo') return this.editor.undo();
    if (action === 'redo') return this.editor.redo();
    const tab = this.shown;
    if (tab.doc.kind !== 'markdown') return;
    if (tab.mode === 'read') this.setMode('edit');
    // Only on the tab it was asked for (the frozen check is the editor's own, see editor.js).
    requestAnimationFrame(() => { if (this.shown === tab) this.editor.format(action); });
  }

  /** A new note opens in edit mode with the caret at the end. */
  startNote() {
    this.editor.view.dispatch({ selection: { anchor: this.editor.view.state.doc.length } });
    this.editor.focus();
  }

  navigate(item) {
    const mode = this.shown.mode;
    this.currentHeading = item.index;
    if (mode === 'read' || mode === 'split') {
      const target = this.article.querySelector(`#${CSS.escape(item.id)}`) ?? this.article.querySelectorAll('h1,h2,h3,h4,h5,h6')[item.index];
      if (target) this.reader.scrollTop += target.getBoundingClientRect().top - this.reader.getBoundingClientRect().top - 18;
    }
    if (mode !== 'read') {
      this.editor.scrollToLine(item.line);
      this.editor.focus();
    }
  }

  navigateRelative(delta) {
    const outline = this.shown.outline;
    if (!outline.length) return;
    const index = this.currentHeading ?? (delta > 0 ? -1 : outline.length);
    this.navigate(outline[Math.min(outline.length - 1, Math.max(0, index + delta))]);
  }

  trackPosition() {
    const tab = this.shown;
    if (!tab) return;
    let active = null;
    let progress = 0;
    if (tab.mode === 'read') {
      // Just past where a jump to a heading puts it.
      const top = this.reader.getBoundingClientRect().top + 30;
      this.article.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((heading, index) => { if (heading.getBoundingClientRect().top <= top) active = index; });
      const max = this.reader.scrollHeight - this.reader.clientHeight;
      progress = max > 1 ? this.reader.scrollTop / max : 1;
    } else {
      const line = this.editor.topLine();
      tab.outline.forEach((item) => { if (item.line <= line) active = item.index; });
      progress = this.editor.progress();
    }
    if (active === null && tab.outline.length) active = tab.outline[0].index;
    this.progress = progress;
    this.currentHeading = active;
  }

  toggleTask(line) {
    this.editor.toggleTask(line);
    this.render();
  }

  // ---------------------------------------------------------------- find

  showFind() {
    if (this.shown.doc.origin === 'blank') return;
    if (this.shown.mode !== 'read') { this.editor.find(); return; }
    this.findOpen = true;
    this.findRequests++;
  }

  /** The last reading-mode hit: its offset, valid for the same term in the same text of this tab. */
  #findHit = null;
  /** The range marked for that hit. */
  #findRange = null;

  /**
   * Finds `term` in the page, after (or before) the last hit, wrapping around. The page is
   * searched itself: window.find also matches the find box, which comes first in the document.
   */
  findInReader(term, backwards = false) {
    this.clearFindHit();
    if (!term) { this.findStatus = ''; return false; }
    const nodes = [];
    let text = '';
    const walker = document.createTreeWalker(this.article, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) { nodes.push({ node, start: text.length }); text += node.data; }
    // Matched on the text itself, so offsets and lengths are the page's even where case folding
    // changes a character's length (İ).
    const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
    const matches = [...text.matchAll(pattern)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
    if (!matches.length) { this.findStatus = t('Sin resultados'); return false; }
    const last = this.#findHit?.text === text && this.#findHit.term === term ? this.#findHit.start : null;
    const match = backwards
      ? (last === null ? matches.at(-1) : matches.findLast((m) => m.start < last) ?? matches.at(-1))
      : (last === null ? matches[0] : matches.find((m) => m.start > last) ?? matches[0]);
    this.#findHit = { text, term, start: match.start };
    // The text node a match starts in, and the one its last character is in.
    const point = (offset, within) => {
      const { node, start: from } = nodes.findLast((item) => (within ? item.start < offset : item.start <= offset));
      return [node, offset - from];
    };
    const range = document.createRange();
    range.setStart(...point(match.start, false));
    range.setEnd(...point(match.end, true));
    // A highlight survives the focus going back to the find box; a selection would not.
    if (globalThis.CSS?.highlights) { setHighlight(range, this.#findRange); this.#findRange = range; }
    else { const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); }
    const box = range.getBoundingClientRect();
    const view = this.reader.getBoundingClientRect();
    if (box.top < view.top || box.bottom > view.bottom) this.reader.scrollTop += box.top - view.top - view.height / 3;
    this.findStatus = '';
    return true;
  }

  /** Takes the last hit's mark away (no result, a new search, the find bar closed). */
  clearFindHit() {
    if (globalThis.CSS?.highlights) { setHighlight(null, this.#findRange); this.#findRange = null; }
    else if (this.article?.contains(window.getSelection()?.anchorNode)) window.getSelection().removeAllRanges();
  }

  findNext(backwards = false) {
    if (this.shown.mode === 'read') { this.findInReader(this.findTerm, backwards); return; }
    if (backwards) this.editor.findPrevious(); else this.editor.findNext();
  }

  findTerm = $state('');
}
