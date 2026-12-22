// What changed between an earlier version of a file and the text on screen, line by line.

import { diffArrays } from 'diff';

/** `{ kind: 'same' | 'added' | 'removed', text }` in order. Texts too different to compare in time count as replaced. */
export function lineDiff(old, now) {
  const [before, after] = [old.split('\n'), now.split('\n')];
  const parts = diffArrays(before, after, { timeout: 1000 }) ?? [{ removed: true, value: before }, { added: true, value: after }];
  return parts.flatMap(({ added, removed, value }) => value.map((text) => ({ kind: added ? 'added' : removed ? 'removed' : 'same', text })));
}
