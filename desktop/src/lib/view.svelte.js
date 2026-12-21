// The focused pane on screen: one CodeMirror view and one reader shared by the pane's tabs.
// Each tab keeps its own editor state, mode and scroll; showing a tab swaps them in.

import { createEditor } from '../editor.js';
import { renderMarkdown, renderDiagrams } from '../render.js';
import { t } from '../i18n.svelte.js';

export const darkQuery = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

export class PaneView {
  currentHeading = $state(null);
  progress = $state(0);
  findOpen = $state(false);
  findStatus = $state('');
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
    this.editor.setLocked(this.wb.frozen);
    let tracking = false;
    const onScroll = () => {
      if (tracking) return;
      tracking = true;
      requestAnimationFrame(() => { tracking = false; this.trackPosition(); });
    };
    let reportTimer;
    reader.addEventListener('scroll', () => {
      onScroll();
      if (this.shown && !this.#loading) this.shown.readerScroll = reader.scrollTop;
      clearTimeout(reportTimer);
      reportTimer = setTimeout(() => this.wb.reportLayout(), 800);
    }, { passive: true });
    let syncing = false;
    this.editor.view.scrollDOM.addEventListener('scroll', () => {
      onScroll();
      if (this.shown?.mode !== 'split' || syncing) return;
      syncing = true;
      requestAnimationFrame(() => { syncing = false; this.scrollReaderToLine(this.editor.topLine()); });
    }, { passive: true });
  }

  setLocked(value) { this.editor?.setLocked(value); }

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
    this.#loading = true;
    tab.editorState ??= this.editor.createState(tab.doc.text, tab.doc);
    this.editor.restore(tab.editorState, tab.mode === 'read' ? tab.lastEditMode : tab.mode);
    this.render({ keepScroll: false });
    this.reader.scrollTop = tab.readerScroll;
    this.#loading = false;
    this.trackPosition();
  }

  /** The document's text was replaced (reload, external change): a fresh editor state, no history. */
  documentReplaced(tab) {
    tab.editorState = this.editor.createState(tab.doc.text, tab.doc);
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
    const scroll = this.reader.scrollTop;
    const { fragment, outline, blocked } = renderMarkdown(tab.doc.text, { allowRemote: tab.remote });
    this.article.replaceChildren(fragment);
    tab.outline = outline;
    tab.blocked = blocked;
    if (keepScroll) this.reader.scrollTop = scroll;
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
        const decoded = decodeURIComponent(source.split(/[?#]/)[0]);
        let url = this.#images.get(path + '\n' + decoded);
        if (!url) {
          const absolute = await this.wb.invoke('resolve_asset', { docPath: path, src: decoded });
          url = this.wb.platform.assetURL(absolute);
          if (url) this.#images.set(path + '\n' + decoded, url);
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

  readerTopLine() {
    const top = this.reader.getBoundingClientRect().top + 16;
    let best = 0;
    for (const node of this.article.querySelectorAll('[data-line]')) {
      if (node.getBoundingClientRect().top > top) break;
      best = Number(node.dataset.line);
    }
    return best;
  }

  scrollReaderToLine(line) {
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
    if (next === tab.mode) return;
    const anchor = tab.mode === 'read' ? this.readerTopLine() : this.editor.topLine();
    const previous = tab.mode;
    tab.mode = next;
    if (next === 'edit' || next === 'source') tab.lastEditMode = next;
    if (next !== 'read') this.editor.setMode(next);
    if (next === 'read' || next === 'split') this.render();
    requestAnimationFrame(() => {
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
    this.setMode(tab.mode === 'edit' || tab.mode === 'source' ? 'read' : tab.lastEditMode);
  }

  format(action) {
    if (action === 'undo') return this.editor.undo();
    if (action === 'redo') return this.editor.redo();
    if (this.shown.mode === 'read') this.setMode('edit');
    requestAnimationFrame(() => this.editor.format(action));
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
  }

  /** The last reading-mode hit: its offset in the page text, valid while that text is unchanged. */
  #findHit = null;

  /**
   * Finds `term` in the page, after (or before) the last hit, wrapping around. The page is
   * searched itself: window.find also matches the find box, which comes first in the document.
   */
  findInReader(term, backwards = false) {
    if (!term) return false;
    const nodes = [];
    let text = '';
    const walker = document.createTreeWalker(this.article, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) { nodes.push({ node, start: text.length }); text += node.data; }
    const haystack = text.toLowerCase();
    const needle = term.toLowerCase();
    const starts = [];
    for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + 1)) starts.push(i);
    if (!starts.length) { this.findStatus = t('Sin resultados'); return false; }
    const last = this.#findHit?.text === text ? this.#findHit.start : null;
    const start = backwards
      ? (last === null ? starts.at(-1) : starts.findLast((i) => i < last) ?? starts.at(-1))
      : (last === null ? starts[0] : starts.find((i) => i > last) ?? starts[0]);
    this.#findHit = { text, start };
    // The text node a match starts in, and the one its last character is in.
    const point = (offset, within) => {
      const { node, start: from } = nodes.findLast((item) => (within ? item.start < offset : item.start <= offset));
      return [node, offset - from];
    };
    const range = document.createRange();
    range.setStart(...point(start, false));
    range.setEnd(...point(start + needle.length, true));
    // A highlight survives the focus going back to the find box; a selection would not.
    if (globalThis.CSS?.highlights) CSS.highlights.set('find', new Highlight(range));
    else { const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); }
    const box = range.getBoundingClientRect();
    const view = this.reader.getBoundingClientRect();
    if (box.top < view.top || box.bottom > view.bottom) this.reader.scrollTop += box.top - view.top - view.height / 3;
    this.findStatus = '';
    return true;
  }

  findNext(backwards = false) {
    if (this.shown.mode === 'read') { this.findInReader(this.findTerm, backwards); return; }
    if (backwards) this.editor.findPrevious(); else this.editor.findNext();
  }

  findTerm = $state('');
}
