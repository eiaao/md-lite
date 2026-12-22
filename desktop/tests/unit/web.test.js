import { describe, expect, it, test } from 'vitest';
import { linkIn, rawURL, webKind, webName, webTitle } from '../../src/lib/web.js';
import { splitSlides } from '../../src/lib/slides.js';
import { renderMarkdown } from '../../src/render.js';
import { runnableShell, scriptShell } from '../../src/lib/run.svelte.js';
import { calls, openFile, settle, setup, until } from './helpers.js';

describe('3.8 web links (WebSourcesTests.swift)', () => {
  it('GitHub and gist pages become the file behind them', () => {
    expect(rawURL('https://github.com/glozahn/md-lite/blob/main/README.md')).toBe('https://raw.githubusercontent.com/glozahn/md-lite/main/README.md');
    expect(rawURL('https://github.com/glozahn/md-lite/blob/main/docs/guide/setup.md#top')).toBe('https://raw.githubusercontent.com/glozahn/md-lite/main/docs/guide/setup.md');
    expect(rawURL('https://github.com/glozahn/md-lite')).toBe('https://raw.githubusercontent.com/glozahn/md-lite/HEAD/README.md');
    expect(rawURL('https://gist.github.com/someone/abc123')).toBe('https://gist.githubusercontent.com/someone/abc123/raw');
    expect(rawURL('https://example.com/notes.md')).toBe('https://example.com/notes.md');
  });

  it('a pasted string is a link only when it is nothing else', () => {
    expect(linkIn('  https://example.com/a.md \n')).toBe('https://example.com/a.md');
    for (const text of ['# Title\nhttps://example.com', 'file:///etc/hosts', 'just words', 'https://', 'javascript:alert(1)']) expect(linkIn(text), text).toBeNull();
  });

  it('is named and shown by its address; scripts and feeds are only text', () => {
    expect(webTitle('https://x.test/docs/My%20notes.md')).toBe('My notes');
    expect(webTitle('https://gist.githubusercontent.com/a/b/raw')).toBe('gist.githubusercontent.com');
    expect(webTitle('https://x.test/')).toBe('x.test');
    expect(webName('https://x.test/a%2.md')).toBe('a%2.md');
    expect(webKind('https://x.test/feed', '<?xml version="1.0"?><rss/>')).toBe('code:xml');
    expect(webKind('https://x.test/raw', '# Title')).toBe('markdown');
    expect(webKind('https://x.test/run.sh', 'ls')).toBe('code:shell');
  });

  it('images and links of a page are relative to it', () => {
    const { fragment, blocked } = renderMarkdown('![a](img/a.png) ![b](//cdn.test/b.png)', { base: 'https://x.test/docs/a.md', allowRemote: true });
    expect([...fragment.querySelectorAll('img')].map((image) => image.getAttribute('src'))).toEqual(['https://x.test/docs/img/a.png', 'https://cdn.test/b.png']);
    expect(blocked).toBe(0);
    expect(renderMarkdown('![a](img/a.png)', { base: 'https://x.test/docs/a.md' }).blocked).toBe(1);
  });
});

describe('3.8 a web document in a tab', () => {
  const link = 'https://x.test/notes.md';
  const open = async (options) => {
    const { platform, workbench } = await setup(options);
    platform.state.pages.set(link, '# Notes\n');
    await workbench.openLink(link);
    return { platform, workbench, tab: workbench.tab };
  };

  it('is read once it is on screen, stays read-only, and is kept in the session', async () => {
    const { platform, workbench, tab } = await open();
    expect([tab.doc.page, tab.doc.text]).toEqual(['unread', '']);
    await tab.doc.load();
    expect([tab.doc.page, tab.doc.text, tab.doc.dirty, tab.doc.fixed]).toEqual(['ready', '# Notes\n', false, true]);
    expect(workbench.snapshot().panes[0].tabs[0]).toMatchObject({ link, path: null, origin: 'web' });
    await workbench.openLink(link);
    expect(workbench.tabs).toHaveLength(1);
    const again = await setup({ session: workbench.snapshot() });
    expect(again.workbench.doc).toMatchObject({ link, page: 'unread' });
    expect(calls(platform, 'write_recovery')).toHaveLength(0);
  });

  it('a page that cannot be read says so and can be tried again; closing does not wait for the network', async () => {
    const { platform, workbench, tab } = await open();
    platform.failNext('fetch_page', 'http-status', { message: '503' });
    await tab.doc.load();
    expect(tab.doc.page).toMatchObject({ error: { code: 'http-status' } });
    platform.hold('fetch_page');
    const loading = tab.doc.load();
    expect(await workbench.closeTab(tab)).toBe(true);
    platform.resume('fetch_page');
    await loading;
    expect(tab.doc.text).toBe('');
  });

  it('saving makes it a file of its own', async () => {
    const { platform, workbench, tab } = await open();
    platform.saveDialog = async (name) => `/docs/${name}`;
    expect(await workbench.save()).toBe(false);
    await tab.doc.load();
    expect(await workbench.save()).toBe(true);
    expect(platform.file('/docs/notes.md').text).toBe('# Notes\n');
    expect(tab.doc).toMatchObject({ link: null, page: null, fixed: false, origin: 'file' });
  });
});

describe('3.9 what can be run', () => {
  it('shell and PowerShell blocks and files, never what only looks like a script', () => {
    expect(['sh', 'bash', 'zsh', 'shell', 'console', 'PowerShell', 'ps1', 'python', ''].map(runnableShell)).toEqual(['shell', 'shell', 'shell', 'shell', 'shell', 'powershell', 'powershell', null, null]);
    expect(['/a/run.sh', 'C:\\a\\run.PS1', '/a/.gitignore', '/a/.bashrc', '/a/script', '/a/a.py'].map(scriptShell)).toEqual(['shell', 'powershell', null, null, null, null]);
  });

  it('asks first, runs what was shown, and nothing from the web', async () => {
    const { platform, workbench } = await setup({ files: { '/docs/a.md': '```sh\nls\n```\n', '/docs/run.sh': 'echo 1\n' } });
    const tab = await openFile(workbench, '/docs/a.md');
    let done = workbench.runCode(tab, 'ls', 'sh');
    await until(() => workbench.confirmation);
    expect(workbench.confirmation).toMatchObject({ text: 'ls', folder: '/docs' });
    workbench.confirmation.answer(false);
    await done;
    expect(calls(platform, 'run_script')).toHaveLength(0);

    done = workbench.runCode(tab, 'ls', 'sh');
    await until(() => workbench.confirmation);
    workbench.confirmation.answer(true);
    await done;
    const [{ args }] = calls(platform, 'run_script');
    expect(args).toMatchObject({ shell: 'shell', text: 'ls', path: null, folder: '/docs' });
    platform.emit('run-output', { id: args.id, text: '\u001b[31mone\u001b[0m\n10%\r20%' });
    platform.emit('run-output', { id: args.id, text: '\r30%\r\ntwo' });
    expect(tab.run.output).toBe('one\n30%\ntwo');
    platform.emit('run-ended', { id: args.id, status: 2 });
    expect([tab.run.running, tab.run.status]).toEqual([false, 2]);

    platform.state.pages.set('https://x.test/run.sh', 'rm -rf /');
    await workbench.openLink('https://x.test/run.sh');
    await workbench.tab.doc.load();
    await workbench.runCode(workbench.tab, 'rm -rf /', 'sh');
    await workbench.runScript(workbench.tab);
    expect(workbench.confirmation).toBeNull();
    expect(calls(platform, 'run_script')).toHaveLength(1);
  });

  it('a script is saved before it runs, and stops with its tab', async () => {
    const { platform, workbench } = await setup({ files: { '/docs/run.sh': 'echo 1\n' } });
    const tab = await openFile(workbench, '/docs/run.sh');
    tab.doc.edited('echo 2\n');
    const done = workbench.runScript(tab);
    await until(() => workbench.confirmation);
    expect(platform.file('/docs/run.sh').text).toBe('echo 2\n');
    workbench.confirmation.answer(true);
    await done;
    expect(calls(platform, 'run_script')[0].args).toMatchObject({ path: '/docs/run.sh', text: 'echo 2\n' });
    await workbench.closeTab(tab);
    await settle();
    expect(calls(platform, 'stop_run')).toHaveLength(1);
  });
});

describe('3.10 slides (SlidesTests.swift)', () => {
  const texts = (source) => splitSlides(source).map(({ text }) => text.trim());

  it('a rule after a blank line starts one', () => {
    const deck = '# One\n\nHello\n\n---\n\n# Two\n\n---\n\n# Three';
    expect(texts(deck)).toEqual(['# One\n\nHello', '# Two', '# Three']);
    expect(splitSlides(deck).map(({ line }) => line)).toEqual([0, 5, 9]);
  });

  it('not a heading\'s underline, nor one in code or front matter', () => {
    expect(texts('Title\n---\n\nText')).toHaveLength(1);
    const slides = splitSlides('---\ntitle: Deck\n---\n# A\n\n```\n\n---\n```\n\n---\n\n# B');
    expect(slides).toHaveLength(2);
    expect(slides[0].text).toContain('```\n\n---\n```');
    expect(slides[1].line).toBe(11);
    expect(texts('\n---\n\n# Only\n\n---\n')).toEqual(['# Only']);
  });
});

describe('3.11 math (MathSyntaxTests)', () => {
  const inline = (text) => [...renderMarkdown(text).fragment.querySelectorAll('span.math')].map((node) => node.dataset.tex);
  const blocks = (text) => [...renderMarkdown(text).fragment.querySelectorAll('.math-block')].map((node) => node.dataset.tex);

  test('inline', () => {
    expect(inline('Energy is $E=mc^2$ and $\\alpha$.')).toEqual(['E=mc^2', '\\alpha']);
    expect(inline('$a_1 + b_1$ and *$x$*, $\\{1\\}$')).toEqual(['a_1 + b_1', 'x', '\\{1\\}']);
    for (const text of ['It costs $5 and $10 today.', 'Spaces $ x $ are not math', 'Escaped \\$x$ stays text', 'no dollars', '`$x$`', '    $x$', 'Text $$a$$ more', '[a](https://x.test/$b$c)', '$5']) expect(inline(text), text).toEqual([]);
    expect(renderMarkdown('It costs $5 and $10 today.').fragment.textContent.trim()).toBe('It costs $5 and $10 today.');
  });

  test('display', () => {
    expect(blocks('$$\n\\int_0^1 x\\,dx\n$$')).toEqual(['\\int_0^1 x\\,dx']);
    expect(blocks('$$x$$')).toEqual(['x']);
    expect(blocks('Where\n$$\na\n= b\n- c\n$$\nnext')).toEqual(['a\n= b\n- c']);
    expect(blocks('- item\n\n  $$x$$\n\n> $$y$$')).toEqual(['x', 'y']);
    expect(blocks('```math\nx^2\n```')).toEqual(['x^2']);
    for (const text of ['Text $$a$$ more', '$$a$$ and $$b$$', '$$', '$$\nnever closed\n\ntext', '$$$$', '```\n$$x$$\n```']) expect(blocks(text), text).toEqual([]);
    const node = renderMarkdown('# T\n\n$$\nx\n$$').fragment.querySelector('.math-block');
    expect([node.dataset.line, node.dataset.end]).toEqual(['2', '5']);
  });

  test('a price in a table of numbers is not math', () => {
    expect(inline('| a | b |\n| - | - |\n| $5 | $6 |')).toEqual([]);
  });
});
