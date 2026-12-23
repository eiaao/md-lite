// Documents read from the web (macOS WebSources): which links lead to one, and what to call it.
// The page itself is read by Rust (web.rs).

import { t } from '../i18n.svelte.js';
import { fileName, kindOf, kindOfName, viewerOf } from './fileTypes.js';

export const isWeb = (href) => /^https?:/i.test(href);

/** The address when `text` is a single web link and nothing else; otherwise null. */
export function linkIn(text) {
  const link = text.trim();
  return /^https?:\/\/\S+$/i.test(link) && URL.canParse(link) ? new URL(link).href : null;
}

/** GitHub pages for files and gists show HTML around the file; this is the address of the file. */
export function rawURL(href) {
  const url = new URL(href);
  url.hash = '';
  const [owner, repository, view, ...rest] = url.pathname.split('/').filter(Boolean);
  if (/^(www\.)?github\.com$/.test(url.hostname)) {
    if ((view === 'blob' || view === 'raw') && rest.length >= 2) return `https://raw.githubusercontent.com/${owner}/${repository}/${rest.join('/')}`;
    if (repository && !view) return `https://raw.githubusercontent.com/${owner}/${repository}/HEAD/README.md`;
  }
  if (url.hostname === 'gist.github.com' && repository) return `https://gist.githubusercontent.com/${owner}/${repository}/raw`;
  return url.href;
}

/** The file name an address ends in; '' when it has none. */
export function webName(link) {
  const name = new URL(link).pathname.split('/').pop();
  try { return fileName(decodeURIComponent(name)); } catch { return name; /* not percent-encoded after all */ }
}

/** The name of the file without its extension, or the site. */
export function webTitle(link) {
  const name = webName(link).replace(/(?<=.)\.[^.]+$/, '');
  return name && name !== 'raw' ? name : new URL(link).hostname;
}

/** By its name; without one a page is Markdown, unless it is markup itself (a feed, HTML). */
export function webKind(link, text) {
  const kind = kindOfName(webName(link));
  // Only text is read from the web, whatever the address ends in.
  if (viewerOf(kind)) return 'markdown';
  return kind ?? (/^\s*<(\?xml|!doctype|html)/i.test(text) ? kindOf('', text) : 'markdown');
}

export function webError(error) {
  if (error.code === 'http-status') return t('El servidor respondió %d.', error.message);
  if (error.code === 'too-large') return t('Elige un archivo de texto de hasta 5 MB.');
  if (error.code === 'not-text') return t('El enlace no lleva a un archivo de texto.');
  return error.message;
}
