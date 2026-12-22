// `[[Note]]` and `[[Note|shown text]]` link to another document by name, wherever it sits in the
// working folder (macOS WikiLinks). notes.rs reads the same links for "Mentioned in".

import { extensionOf, fileName, kindOfName } from './fileTypes.js';

const link = /\[\[([^[\]\n]+)\]\]/g;

/** The links in a text: `{ start, end, target, label }`. */
export function wikiLinks(text) {
  return [...text.matchAll(link)].flatMap(({ 0: whole, 1: inner, index }) => {
    const [target, ...rest] = inner.split('|');
    const label = rest.join('|').trim() || target.trim();
    return target.trim() ? [{ start: index, end: index + whole.length, target: target.trim(), label }] : [];
  });
}

/** markdown-it rule: a real link that begins with "[[" (`[[1]](url)`, a defined reference, a footnote) stays one. */
export function wikiPlugin(md) {
  md.inline.ruler.before('link', 'wiki', (state, silent) => {
    // Silent: a link looks for the end of its label. For it these are plain brackets.
    if (silent || state.linkLevel > 0 || !state.src.startsWith('[[', state.pos)) return false;
    const close = state.src.indexOf(']]', state.pos);
    const [found] = close < 0 ? [] : wikiLinks(state.src.slice(state.pos, close + 2));
    if (!found || found.start !== 0 || state.src[close + 2] === '(' || found.target.startsWith('^')) return false;
    if (state.env.references?.[md.utils.normalizeReference(state.src.slice(state.pos + 2, close))]) return false;
    const open = state.push('link_open', 'a', 1);
    open.attrs = [['class', 'wiki'], ['href', '#'], ['data-wiki', found.target], ['title', found.target]];
    state.push('text', '', 0).content = found.label;
    state.push('link_close', 'a', -1);
    state.pos = close + 2;
    return true;
  });
}

/** The note a link names, without the heading after "#". */
export const noteOf = (target) => target.split('#')[0].trim();

/** The file names a link may mean. */
export const noteNames = (note) => (extensionOf(note) && kindOfName(note) ? [note] : [`${note}.md`, `${note}.markdown`, note]);

/** The file in the working folder a link means, by its name or the end of its path. */
export function findNote(note, files) {
  const ends = noteNames(note).map((name) => `/${name.replaceAll('\\', '/').toLowerCase()}`);
  return files.find((path) => ends.some((end) => path.replaceAll('\\', '/').toLowerCase().endsWith(end))) ?? null;
}

export const noteTitle = (note) => fileName(note);
