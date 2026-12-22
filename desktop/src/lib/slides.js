// A Markdown document as slides (macOS Slides): a `---` line with a blank line before it starts a
// new one. Right under a line of text, `---` stays a heading's underline, as in CommonMark.

import { frontMatter } from '../render.js';

/** `{ text, line }` of each slide; `line` is where it begins in the document. Empty ones are left out. */
export function splitSlides(source) {
  const slides = [];
  let current = [];
  let start = 0;
  let fence = null;
  const end = () => { slides.push({ text: current.join('\n'), line: start }); };
  (frontMatter(source)?.masked ?? source).split('\n').forEach((line, number) => {
    const trimmed = line.trim();
    if (fence) {
      if (trimmed.startsWith(fence)) fence = null;
    } else if (/^(```|~~~)/.test(trimmed)) {
      fence = trimmed.slice(0, 3);
    } else if (trimmed === '---' && !current.at(-1)?.trim()) {
      end();
      current = [];
      start = number + 1;
      return;
    }
    current.push(line);
  });
  end();
  return slides.filter(({ text }) => text.trim());
}

/** Whether there is more than one slide to show. */
export const hasSlides = (doc) => doc.kind === 'markdown' && doc.text.includes('\n---') && splitSlides(doc.text).length > 1;
