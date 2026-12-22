import { expect, test } from 'vitest';
import { outlineOf, renderMarkdown } from '../../src/render.js';

test('T8 the outline alone is the same as the page\'s outline', () => {
  const source = [
    '---', 'title: Demo', '---', '', '# Title with `code` and [link](https://a.b)', '', 'text', '',
    '<h1 align="center">', '  <img src="x.png"> HTML title', '</h1>', '', '<div><h2>In a div</h2></div>', '',
    'Setext *title*', '---', '', '> ## In a quote', '', '- item', '', '  ### In a list', '',
    '## Same', '', '## Same', '', '##', '', '## ![remote](https://a.b/i.png) &amp; www.example.com README.md', '',
    '```md', '# not a heading', '```', '', '<!-- # comment -->', '', '#### Last <b>bold</b>', '',
  ].join('\n');
  const { outline } = renderMarkdown(source);
  expect(outline).toHaveLength(10);
  expect(outlineOf(source)).toEqual(outline);
  expect(outlineOf(source, { allowRemote: true })).toEqual(renderMarkdown(source, { allowRemote: true }).outline);
});
