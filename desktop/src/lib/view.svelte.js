// The focused pane on screen: one CodeMirror view and one reader shared by the pane's tabs.
// Each tab keeps its own editor state, mode and scroll; showing a tab swaps them in.

import { createEditor } from '../editor.js';
import { outlineOf, renderFile, renderMarkdown, renderDiagrams } from '../render.js';
import { allowedMode } from './fileTypes.js';
import { t } from '../i18n.svelte.js';

export const darkQuery = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

export class PaneView {
  currentHeading = $state(null);
  progress = $state(0);
  findOpen = $state(false);
  findStatus = $state('');
  /** Bumped each time find is asked for: the box takes the focus even when it is already open. */
  findRequests = $state(0);
  focusMode = $state(false);
  systemDark = $state(darkQuery?.matches ?? false);
  shown = null;
  #renderTimer;
  #loading = false;
  #images = new Map();

  constructor(workbench) {
    this.wb = workbench;
    darkQuery?.addEventListener('change', () => { this.systemDark = darkQuery.matches; this.render(); });
  }

  get dark() {
    const theme = this.wb.prefs.values.theme;
    return theme === 'dark' || (theme === 'system' && this.systemDark);
  }

  get tab() { return this.shown; }

  /** Called once the pane's elements exist. */
  mount({ editorHost, reader, article, panes }) {
    this.reader = reader;
    this.article = article;
    this.panes = panes;
    this.editor = createEditor(editorHost, {
      onChange: (owner, update) => {
        if (!owner) return;
        owner.edited(update.state.doc.toString());
        if (owner === this.shown?.doc && !this.#loading) this.scheduleRender();
      },
    });
    let tracking = false;
    const onScroll = () => {
      if (tracking) return;
      tracking = true;
      requestAnimationFrame(() => { tracking = false; this.trackPosition(); });
    };
    let reportTimer;
    reader.addEventListener('scroll', () => {
      onScroll();
      if (this.shown && !this.#loading) {
        this.shown.readerScroll = reader.scrollTop;
        this.shown.followsEnd = reader.scrollTop + reader.clientHeight >= reader.scrollHeight - 40;
      }
      clearTimeout(reportTimer);
      reportTimer = setTimeout(() => this.wb.reportLayout(), 800);
    }, { passive: true });
    let syncing = false;
    this.editor.view.scrollDOM.addEventListener('scroll', () => {
      onScroll();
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

  stateOf(tab) { return tab === this.shown ? this.editor.state : tab.editorState; }

  /** Puts a tab on screen, keeping the previous one's editor state and scroll. */
  show(tab) {
    if (tab === this.shown) return;
    const previous = this.shown;
    if (previous) {
      previous.editorState = this.editor.state;
      previous.readerScroll = this.reader.scrollTop;
    }
    this.shown = tab;
    this.currentHeading = null;
    this.findOpen = false;
    this.findStatus = '';
    this.#findHit = null;
    this.#loading = true;
    tab.editorState ??= this.#editorStateOf(tab);
    this.editor.restore(tab.editorState, tab.mode === 'read' ? tab.lastEditMode : tab.mode);
    // Only a real position is put back: a pending "top" would undo the first scroll the user makes
    // once a hidden editor shows.
    if (tab.editorScroll) this.editor.scrollToPosition(tab.editorScroll);
    this.render({ keepScroll: false });
    if (!this.#follows(tab)) this.reader.scrollTop = tab.readerScroll;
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
    tab.editorState = this.#editorStateOf(tab);
    tab.fitMode();
    if (tab !== this.shown) return;
    this.#loading = true;
    this.editor.restore(tab.editorState, tab.mode === 'read' ? tab.lastEditMode : tab.mode);
    this.#loading = false;
    this.render();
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
    tab.outline = outline;
    tab.blocked = blocked;
    if (this.#follows(tab)) this.reader.scrollTop = this.reader.scrollHeight;
    else if (keepScroll) this.reader.scrollTop = scroll;
    this.resolveImages();
    renderDiagrams(this.article, this.dark);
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

  setMode(next) {
    const tab = this.shown;
    next = allowedMode(tab.doc.kind, next);
    if (next === tab.mode) return;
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
    if (tab.mode === 'read' || tab.mode === 'split') {
      const top = this.reader.getBoundingClientRect().top + 90;
      this.article.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((heading, index) => { if (heading.getBoundingClientRect().top <= top) active = index; });
      const max = this.reader.scrollHeight - this.reader.clientHeight;
      progress = max > 1 ? this.reader.scrollTop / max : 1;
    } else {
      const line = this.editor.topLine();
      tab.outline.forEach((item) => { if (item.line <= line) active = item.index; });
      const scroller = this.editor.view.scrollDOM;
      const max = scroller.scrollHeight - scroller.clientHeight;
      progress = max > 1 ? scroller.scrollTop / max : 1;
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
    if (this.shown.mode !== 'read') { this.editor.find(); return; }
    this.findOpen = true;
    this.findRequests++;
  }

  /** The last reading-mode hit: its offset, valid for the same term in the same text of this tab. */
  #findHit = null;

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
    if (globalThis.CSS?.highlights) CSS.highlights.set('find', new Highlight(range));
    else { const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); }
    const box = range.getBoundingClientRect();
    const view = this.reader.getBoundingClientRect();
    if (box.top < view.top || box.bottom > view.bottom) this.reader.scrollTop += box.top - view.top - view.height / 3;
    this.findStatus = '';
    return true;
  }

  /** Takes the last hit's mark away (no result, a new search, the find bar closed). */
  clearFindHit() {
    if (globalThis.CSS?.highlights) CSS.highlights.delete('find');
    else if (this.article?.contains(window.getSelection()?.anchorNode)) window.getSelection().removeAllRanges();
  }

  findNext(backwards = false) {
    if (this.shown.mode === 'read') { this.findInReader(this.findTerm, backwards); return; }
    if (backwards) this.editor.findPrevious(); else this.editor.findNext();
  }

  findTerm = $state('');
}
