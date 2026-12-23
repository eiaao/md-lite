// PDF files, drawn by PDF.js (loaded only for them). Nothing in a file is run: its scripts need a
// part of PDF.js that is not here.

import { AnnotationMode, getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { EventBus, PDFLinkService, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';
import 'pdfjs-dist/legacy/web/pdf_viewer.css';

GlobalWorkerOptions.workerSrc = worker;
/** Character maps, the standard fonts and image decoders (vite.config.js). */
const data = new URL(import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : '/pdfjs/', document.baseURI).href;
const FIT = 'page-width';

/** Shows a file in `container`, from `page` on. `onPage` hears which page is at the top. */
export async function openPDF(container, url, { page, onPage }) {
  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus });
  const viewer = new PDFViewer({ container, eventBus, linkService, annotationMode: AnnotationMode.ENABLE, annotationEditorMode: -1, removePageBorders: true });
  linkService.setViewer(viewer);
  // The page's security rules do not allow WebAssembly; the decoders are there as scripts too.
  const loading = getDocument({ url, cMapUrl: `${data}cmaps/`, standardFontDataUrl: `${data}standard_fonts/`, wasmUrl: `${data}wasm/`, useWasm: false });
  const file = await loading.promise;
  eventBus.on('pagesinit', () => {
    viewer.currentScaleValue = FIT;
    viewer.currentPageNumber = Math.min(page, file.numPages);
    eventBus.on('pagechanging', ({ pageNumber }) => onPage(pageNumber));
  });
  viewer.setDocument(file);
  linkService.setDocument(file);
  const resized = new ResizeObserver(() => { if (viewer.currentScaleValue === FIT) viewer.currentScaleValue = FIT; });
  resized.observe(container);
  return {
    pages: file.numPages,
    /** `origin`: the point of the window that stays where it is. */
    zoom(factor, origin) { viewer.updateScale({ scaleFactor: factor, origin }); },
    fit() { viewer.currentScaleValue = FIT; },
    close() {
      resized.disconnect();
      viewer.setDocument(null);
      return loading.destroy();
    },
  };
}
