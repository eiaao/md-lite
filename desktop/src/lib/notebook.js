// A Jupyter notebook as Markdown (macOS Notebook.swift): its text cells as they are, code and
// output in blocks, pictures inline. Its code is shown and never offered to run.

/** Text kept as one string or as a list of lines; null for anything else. */
const textOf = (value) => (Array.isArray(value) ? value.join('') : typeof value === 'string' ? value : null);

/** The fence is longer than any run of backticks inside. */
function fenced(text, language) {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), ([run]) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${text.replace(/\n$/, '')}\n${fence}`;
}

function outputMarkdown({ text, data = {}, traceback }) {
  // Tracebacks carry terminal colours.
  if (traceback) return fenced(traceback.join('\n').replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''), '');
  if (textOf(text) !== null) return fenced(textOf(text), '');
  for (const type of ['image/png', 'image/jpeg']) {
    const image = textOf(data[type]);
    if (image !== null) return `![](data:${type};base64,${image.replace(/\s/g, '')})`;
  }
  const plain = textOf(data['text/plain']);
  return textOf(data['text/markdown']) ?? (plain === null ? null : fenced(plain, ''));
}

/** Null when the text is not a notebook. */
export function notebookMarkdown(text) {
  try {
    const { cells, metadata } = JSON.parse(text);
    const language = metadata?.language_info?.name ?? '';
    const parts = cells.flatMap(({ cell_type: type, source, outputs = [] }) => {
      const own = textOf(source);
      if (own === null) throw new TypeError('a cell without text');
      if (type === 'markdown') return [own];
      if (type !== 'code') return [fenced(own, '')];
      return [own && fenced(own, language), ...outputs.map(outputMarkdown)].filter(Boolean);
    });
    return parts.join('\n\n');
  } catch {
    return null; // Shown as the JSON it is, or as written.
  }
}
