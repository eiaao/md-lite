import { describe, it, expect } from 'vitest';
import { blockMarks } from '../../src/lib/lineChanges.svelte.js';
import { renderMarkdown } from '../../src/render.js';
import { wordCount } from '../../src/lib/words.js';
import { resolveLanguage } from '../../src/i18n.svelte.js';
import { setup, openFile } from './helpers.js';

const change = (kind, start, end = start) => ({ kind, start, end });

describe('2.9 marks beside the page', () => {
  const blocks = [{ start: 0, end: 1 }, { start: 2, end: 4 }, { start: 5, end: 8 }];

  it('a changed line marks its whole block; added only when all of it is new', () => {
    expect(blockMarks([change('modified', 3, 4)], blocks)).toEqual([{ kind: 'modified', block: 1 }]);
    expect(blockMarks([change('added', 4, 8)], blocks)).toEqual([{ kind: 'added', block: 2 }]);
    expect(blockMarks([change('added', 6, 7)], blocks)).toEqual([{ kind: 'modified', block: 2 }]);
    expect(blockMarks([change('modified', 0, 6)], blocks).map((mark) => mark.block)).toEqual([0, 1, 2]);
  });

  it('a deletion inside a block changes it; between blocks it goes before the next, or at the end', () => {
    expect(blockMarks([change('deleted', 3)], blocks)).toEqual([{ kind: 'modified', block: 1 }]);
    expect(blockMarks([change('deleted', 2)], blocks)).toEqual([{ kind: 'deleted', block: 1 }]);
    expect(blockMarks([change('deleted', 4)], blocks)).toEqual([{ kind: 'deleted', block: 2 }]);
    expect(blockMarks([change('deleted', 8)], blocks)).toEqual([{ kind: 'deleted', block: 3 }]);
  });

  it('blocks on the page know the lines they come from', () => {
    const { fragment } = renderMarkdown('---\na: 1\n---\n# T\n\n- one\n- two\n\n\n```js\nx\n```\n\n    indented\n\n| a |\n|---|\n| b |\n');
    const at = [...fragment.querySelectorAll('[data-end]')].map((node) => [node.tagName, Number(node.dataset.line), Number(node.dataset.end)]);
    expect(at).toEqual([['DIV', 0, 3], ['H1', 3, 4], ['UL', 5, 7], ['LI', 5, 6], ['LI', 6, 7], ['DIV', 9, 12], ['DIV', 13, 14], ['TABLE', 15, 18]]);
  });
});

describe('2.9 comparing with the staged version', () => {
  it('keeps the last marks while typing and takes only those of the text it has', async () => {
    const { platform, workbench } = await setup();
    const { doc, lines } = await openFile(workbench, '/docs/a.md');
    platform.state.gitLines = ({ text }) => ({ tracked: true, changes: text === null ? null : [change('modified', 0, text.length)] });
    await lines.refresh();
    const first = lines.result;
    expect(first).toEqual({ version: doc.version, changes: [change('modified', 0, 6)] });
    const late = lines.refresh();
    doc.edited('typed');
    await late;
    expect(lines.result).toBe(first);
    await lines.catchUp();
    expect(lines.result).toEqual({ version: doc.version, changes: [change('modified', 0, 5)] });
    // Off: only whether the file is tracked is asked, so the switch stays in the footer.
    await workbench.prefs.update({ lineChanges: false });
    await lines.refresh();
    expect(lines.tracked).toBe(true);
    expect(platform.state.calls.findLast((call) => call.cmd === 'git_lines').args.text).toBeNull();
  });

  it('typing in a file outside Git starts nothing', async () => {
    const { platform, workbench } = await setup();
    const { doc, lines } = await openFile(workbench, '/docs/a.md');
    await lines.refresh();
    const before = platform.state.calls.length;
    doc.edited('typed');
    await lines.catchUp();
    expect(platform.state.calls.slice(before).filter((call) => call.cmd === 'git_lines')).toEqual([]);
  });
});

describe('2.1 Simplified Chinese', () => {
  it('follows the system when that is Simplified Chinese', () => {
    const preferred = (...tags) => { Object.defineProperty(navigator, 'languages', { value: tags, configurable: true }); return resolveLanguage('system'); };
    expect(preferred('zh-CN', 'en')).toBe('zh-Hans');
    expect(preferred('zh')).toBe('zh-Hans');
    expect(preferred('zh-TW', 'es-MX')).toBe('es');
    expect(preferred('zh-HK')).toBe('en');
    expect(preferred('de', 'en-GB')).toBe('en');
    expect(resolveLanguage('zh-Hans')).toBe('zh-Hans');
  });

  it('counts Han characters one by one, and other words whole', () => {
    expect(wordCount('你好，world 2024！', 'zh-Hans')).toBe(4);
    expect(wordCount('two words', 'zh-Hans')).toBe(2);
    expect(wordCount('你好 world', 'en')).toBe(2);
  });
});
