// How a document's lines differ from the version staged in Git, and where that shows on the page.

import { merged } from './merged.js';

export class LineChanges {
  /** Whether Git tracks the file; null until it is known. */
  tracked = $state(null);
  /** `{ version, changes }`: the changes in that version of the text. */
  result = $state.raw(null);
  #wb;

  constructor(doc, workbench) {
    this.doc = doc;
    this.#wb = workbench;
  }

  refresh = merged(async () => {
    const { path, version, text, tail, viewer } = this.doc;
    if (!path || viewer) return;
    const shown = this.#wb.prefs.values.lineChanges;
    const { tracked, changes } = await this.#wb.invoke('git_lines', { path, text: shown ? text : null, tail });
    // Saved under another name meanwhile: that asks again.
    if (path !== this.doc.path) return;
    this.tracked = tracked;
    if (!tracked) this.result = null;
    // Otherwise typed meanwhile: the last marks stay until typing pauses.
    else if (changes && version === this.doc.version) this.result = { version, changes };
  });

  /** After typing pauses. Nothing to do for a file known to be outside Git. */
  async catchUp() {
    if (this.tracked !== false && this.result?.version !== this.doc.version) await this.refresh();
  }
}

/**
 * Marks for the reading view, which shows blocks rather than lines. A block a change touches is
 * marked as a whole, added only when an addition covers all of it. A deletion inside a block marks
 * it modified; between blocks it goes at the top of the next one, or after the last.
 * `blocks` are `{ start, end }` lines in order. Returns `{ kind, block }`, where a deletion's block
 * is the one after it (`blocks.length` at the end).
 */
export function blockMarks(changes, blocks) {
  const kinds = new Map();
  const deletions = new Set();
  let first = 0;
  for (const { kind, start, end } of changes) {
    // Blocks that end before this change cannot meet it or any later one.
    while (first < blocks.length && blocks[first].end <= start) first++;
    if (kind === 'deleted') {
      if (blocks[first]?.start < start) kinds.set(first, 'modified');
      else deletions.add(first);
      continue;
    }
    for (let i = first; i < blocks.length && blocks[i].start < end; i++) {
      const covered = kind === 'added' && start <= blocks[i].start && blocks[i].end <= end;
      kinds.set(i, covered && kinds.get(i) !== 'modified' ? 'added' : 'modified');
    }
  }
  return [...[...kinds].map(([block, kind]) => ({ kind, block })), ...[...deletions].map((block) => ({ kind: 'deleted', block }))]
    .sort((a, b) => a.block - b.block);
}
