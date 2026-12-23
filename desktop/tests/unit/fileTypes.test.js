import { describe, expect, it } from 'vitest';
import { allowedMode, extensionOf, fileSize, kindOf, kindOfName, labelOf, markdownTable, parseDelimited, prettyJSON } from '../../src/lib/fileTypes.js';
import { renderFile } from '../../src/render.js';

// Mirrors FileTypesTests.swift and TextDetectionTests.swift.
describe('1.5 kinds', () => {
  it.each([
    ['README.md', 'markdown'], ['schema.SQL', 'code:sql'], ['deploy.sh', 'code:shell'], ['config.yml', 'code:yaml'], ['Cargo.toml', 'code:ini'],
    ['notes.txt', 'text'], ['people.csv', 'csv'], ['people.tsv', 'tsv'], ['server.log', 'log'], ['Dockerfile', 'code:dockerfile'],
    ['Dockerfile.dev', 'code:dockerfile'], ['Makefile', 'code:makefile'], ['.env.local', 'code:ini'], ['photo.JPG', 'view:image'], ['archive.zip', null],
    ['a.pdf', 'view:pdf'], ['a.mp4', 'view:media'], ['a.svg', 'svg'], ['a.ipynb', 'notebook'], ['a.docx', null], ['a.rtf', null],
    ['constructor', null], ['a.constructor', null],
  ])('%s is %s', (name, kind) => expect(kindOfName('C:\\work.d\\' + name)).toBe(kind));

  it.each([
    ['tool', '#!/bin/zsh -e\necho ok', 'code:shell'], ['app.custom', '#!/usr/bin/env node\nconsole.log(1)', 'code:javascript'],
    ['u', "#!/usr/bin/env -S python3 -u\nprint('ok')", 'code:python'], ['data.unknown', '  {"ok": true}\n', 'code:json'],
    ['page', '<!DOCTYPE html><html></html>', 'code:html'], ['sample', 'def main():\n    print(123)\n', 'code:python'],
    ['task', 'set -euo pipefail\necho "$HOME"', 'code:shell'], ['ruby-tool', '#!/usr/bin/ruby3.2\nputs :ok', 'code:ruby'],
    ['wrapper', '#!/usr/bin/env custom\nfrom pathlib import Path\n', 'code:python'], ['config', 'name: script\nverbose: true\n', 'code:yaml'],
    ['settings', '[local]\nvalue=123', 'code:ini'], ['query', 'SELECT name FROM docs', 'code:sql'],
    ['note', '欢迎使用\n# 这只是普通文字\n', 'text'], ['empty', '', 'text'], ['doc.md', '#!/bin/bash\necho hello', 'markdown'],
  ])('the text of %s decides when its name does not', (name, text, kind) => expect(kindOf('/docs/' + name, text)).toBe(kind));

  it('modes, labels and extensions', () => {
    expect(allowedMode('log', 'split')).toBe('read');
    expect(allowedMode('view:pdf', 'source')).toBe('read');
    expect(allowedMode('svg', 'edit')).toBe('source');
    expect(allowedMode('code:sql', 'edit')).toBe('source');
    expect(allowedMode('markdown', 'edit')).toBe('edit');
    expect(['code:sql', 'text', 'tsv', 'svg', 'notebook', 'markdown'].map(labelOf)).toEqual(['SQL', 'TXT', 'TSV', 'SVG', 'IPYNB', null]);
    expect([0, 1023, 1536, 5 * 1024 ** 3].map(fileSize)).toEqual(['0 B', '1023 B', '1.5 KB', '5.0 GB']);
    expect(['a/b.c/Makefile', '.env', 'x.tar.GZ'].map(extensionOf)).toEqual(['', '', 'GZ']);
  });
});

// Mirrors testNotebookReadsAsADocument and testTasksInANotebookAreNotToggled.
describe('notebooks', () => {
  const notebook = {
    metadata: { language_info: { name: 'python' } },
    cells: [
      { cell_type: 'markdown', source: ['# Report\n', 'Some *text*.\n\n- [ ] task'] },
      { cell_type: 'code', source: "print('```')", outputs: [
        { output_type: 'stream', text: ['line one\n', 'line two\n'] },
        { output_type: 'display_data', data: { 'image/png': 'iVBO\nRw0=', 'text/plain': '<Figure>', 'application/json': {} } },
        { output_type: 'error', traceback: ['\u001b[31mValueError\u001b[0m: bad'] },
      ] },
    ],
  };

  it('reads as a document that leads nowhere in the file', () => {
    const { fragment, outline } = renderFile(JSON.stringify(notebook), 'notebook', { canRun: true });
    expect(fragment.querySelector('h1').textContent).toBe('Report');
    expect([...fragment.querySelectorAll('pre')].map((pre) => pre.textContent)).toEqual(["print('```')\n", 'line one\nline two\n', 'ValueError: bad\n']);
    expect(fragment.querySelector('img').getAttribute('src')).toBe('data:image/png;base64,iVBORw0=');
    expect(fragment.querySelector('input.task').disabled).toBe(true);
    expect(fragment.querySelectorAll('[data-line], .run')).toHaveLength(0);
    expect(outline).toEqual([]);
  });

  it('is shown as written when it is not one', () => {
    for (const text of ['{"a": 1}', 'broken', '{"cells":[{"cell_type":"code"}]}']) expect(renderFile(text, 'notebook').fragment.querySelector('code').textContent).toBe(text);
  });
});

describe('tables', () => {
  it('parses quoted fields', () => {
    const rows = parseDelimited('name,quote,city\r\nAda,"Hello, ""world""",London\nGrace,"two\nlines",\n', ',');
    expect(rows).toEqual([['name', 'quote', 'city'], ['Ada', 'Hello, "world"', 'London'], ['Grace', 'two\nlines', '']]);
    expect(parseDelimited('a\tb\n1\t2', '\t')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('becomes a capped Markdown table', () => {
    expect(markdownTable('name,note\nAda,a|b *x*\nGrace\n', ',').split('\n')).toEqual(['| name | note |', '| --- | --- |', '| Ada | a\\|b \\*x\\* |', '| Grace |  |']);
    const many = 'n\n' + Array.from({ length: 30 }, (_, i) => i + 1).join('\n');
    expect(markdownTable(many, ',', 10)).toContain('*10 / 30*');
    expect(markdownTable('', ',')).toBe('');
  });
});

describe('1.7 minified JSON', () => {
  it('is indented in order', () => {
    const minified = `{"zeta":1,"alpha":{"list":[1,2,{"inner":"a,b:c"}],"empty":{ }},"note":"say \\"hi\\"","padding":"${'x'.repeat(200)}"}`;
    const pretty = prettyJSON(minified);
    expect(pretty.split('\n').slice(0, 5)).toEqual(['{', '  "zeta": 1,', '  "alpha": {', '    "list": [', '      1,']);
    expect(pretty).toContain('"inner": "a,b:c"');
    expect(pretty).toContain('"empty": {}');
    expect(pretty.replace(/\s/g, '')).toBe(minified.replace(/\s/g, ''));
    expect(prettyJSON('{\n  "a": 1\n}')).toBe('{\n  "a": 1\n}');
    const broken = '{' + 'x'.repeat(300);
    expect(prettyJSON(broken)).toBe(broken);
  });
});

describe('files as they are', () => {
  const show = (text, kind) => { const div = document.createElement('div'); div.append(renderFile(text, kind).fragment); return div; };
  it('code and text are not Markdown', () => {
    const sql = show('SELECT * FROM users -- *not* markdown\n# not a heading <b>\n', 'code:sql');
    expect(sql.querySelector('h1, em, b')).toBe(null);
    expect(sql.querySelector('code').textContent).toBe('SELECT * FROM users -- *not* markdown\n# not a heading <b>');
    expect(sql.querySelector('.hljs-keyword')).not.toBe(null);
    expect(sql.querySelector('.lang').textContent).toBe('sql');
    const text = show('# Title?\n**plain** <i>\n', 'text');
    expect(text.textContent).toBe('# Title?\n**plain** <i>\n');
    expect(text.querySelector('i')).toBe(null);
  });
  it('a CSV is a table with its text as written', () => {
    const table = show('name,age\nAda &amp; Co,<b>36</b>\n', 'csv');
    expect([...table.querySelectorAll('td')].map((cell) => cell.textContent)).toEqual(['Ada &amp; Co', '<b>36</b>']);
  });
  it.each(['shell', 'objectivec', 'dart', 'scala', 'lua', 'elixir', 'graphql', 'makefile', 'perl', 'r', 'powershell', 'nix', 'julia', 'html', 'zig'])(
    '%s shows its text', (language) => expect(show('a = 1\n', `code:${language}`).querySelector('code').textContent).toBe('a = 1'));
});
