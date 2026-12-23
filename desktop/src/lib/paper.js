// Printing a document, and writing it as HTML or PDF (macOS DocumentActions). What prints is the
// `#print` article alone, always light (styles.css, @media print).

import { renderDiagrams } from '../render.js';
import { currentLanguage } from '../i18n.svelte.js';
import { renderMath } from './math.js';
import { drawFile, renderDocument, resolveImages } from './page.js';
import css from './export.css?raw';

/** Where Letter paper is the usual one; A4 everywhere else. */
const letter = ['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE'].includes(new Intl.Locale(navigator.language).maximize().region);

/** Puts the document on paper, with everything in it drawn, for as long as `use` takes. */
async function onPaper(wb, { title, remote, ...doc }, use) {
  document.getElementById('print')?.remove();
  const page = Object.assign(document.createElement('article'), { id: 'print', className: 'markdown' });
  page.append(renderDocument(doc, { allowRemote: remote }).fragment);
  document.body.append(page);
  const name = document.title;
  // The name the print dialog offers for a file.
  document.title = title;
  try {
    await Promise.all([renderMath(page), renderDiagrams(page, false), resolveImages(page, doc.path, wb), drawFile(page, doc)]);
    await Promise.all([...page.querySelectorAll('img[src]')].map((image) => {
      image.loading = 'eager';
      // A picture that cannot be shown leaves its text, as on screen.
      return image.decode().catch(() => {});
    }));
    await use();
  } finally {
    document.title = name;
    page.remove();
  }
}

export const print = (wb, doc) => onPaper(wb, doc, () => new Promise((resolve) => {
  window.addEventListener('afterprint', resolve, { once: true });
  window.print();
}));

export const writePDF = (wb, doc, path) => onPaper(wb, doc, () => wb.invoke('print_pdf', { windowLabel: wb.windowLabel, path, letter }));

/** The document as a page of its own, with no scripts. Images stay where they are. */
export async function toHTML({ title, ...doc }) {
  const { fragment } = renderDocument(doc, { allowRemote: true });
  // Still in the parser's own document, so nothing in it loads.
  const page = fragment.ownerDocument.createElement('article');
  page.append(fragment);
  await Promise.all([renderMath(page), renderDiagrams(page, false), drawFile(page, doc)]);
  for (const button of page.querySelectorAll('.codehead button')) button.remove();
  for (const image of page.querySelectorAll('img[data-local]')) image.setAttribute('src', image.dataset.local);
  for (const box of page.querySelectorAll('input.task')) { box.toggleAttribute('checked', box.checked); box.disabled = true; }
  for (const link of page.querySelectorAll('a.wiki')) link.replaceWith(link.textContent);
  for (const node of page.querySelectorAll('*')) for (const name of Object.keys(node.dataset ?? {})) if (['line', 'end', 'local', 'label', 'language', 'source'].includes(name)) delete node.dataset[name];
  const name = Object.assign(document.createElement('title'), { textContent: title }).outerHTML;
  return `<!doctype html>
<html lang="${currentLanguage()}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="DocDazi">
${name}
<style>
${css}</style>
</head>
<body>
${page.outerHTML}
</body>
</html>
`;
}
