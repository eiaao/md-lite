// A document as a page: on screen (view.svelte.js), as slides, on paper and in an exported file.

import { renderFile, renderMarkdown, renderSource } from '../render.js';
import { fitDrawing } from './drawing.js';

/** `doc` is `{ text, kind, link }`; the result is that of `renderMarkdown`. */
export function renderDocument({ text, kind, link }, options) {
  return kind === 'markdown' ? renderMarkdown(text, { ...options, base: link }) : renderFile(text, kind, { ...options, base: link });
}

/** Settles when an SVG file is drawn at its size, or shown as written. */
export const drawFile = (root, { text, kind }) => (kind === 'svg' ? fitDrawing(root, () => renderSource(text, kind)) : null);

/** The address each local image is shown from, by document and reference. */
const known = new Map();

/** Shows the local images of a page of the document at `path`; settles when each has its address. */
export async function resolveImages(root, path, wb) {
  if (!path) return;
  await Promise.all([...root.querySelectorAll('img[data-local]')].map(async (image) => {
    const source = image.dataset.local;
    const key = `${path}\n${source}`;
    try {
      if (!known.has(key)) {
        // The reference as written: Rust drops ?query and #fragment and decodes %-escapes, once.
        const url = wb.platform.assetURL(await wb.invoke('resolve_asset', { docPath: path, src: source }));
        if (url) known.set(key, url);
      }
      if (known.has(key)) image.src = known.get(key);
    } catch {
      // A missing image shows as a chip with its name.
      image.replaceWith(Object.assign(document.createElement('span'), { className: 'image-chip', textContent: image.alt || source }));
    }
  }));
}
