import { test, expect, mod } from './fixtures.js';

const long = Array.from({ length: 60 }, (_, i) => `## Section ${i + 1}\n\n${'Lorem ipsum dolor sit amet. '.repeat(12)}\n`).join('\n');

test.describe('G1 modes', () => {
  test('G1 Ctrl+1–4 switch modes and Ctrl+E returns to the last edit mode', async ({ app, page }) => {
    await app.open('/docs/a.md', '# A\n\ntext\n');
    const panes = page.locator('.p-views');
    for (const [key, mode, label] of [['2', 'edit', 'EDITOR'], ['3', 'source', 'SOURCE'], ['4', 'split', 'SPLIT'], ['1', 'read', 'READING']]) {
      await page.keyboard.press(`${mod}+${key}`);
      await expect(panes).toHaveAttribute('data-mode', mode);
      await expect(page.locator('.p-mode-label')).toHaveText(label);
    }
    await page.keyboard.press(`${mod}+3`);
    await page.keyboard.press(`${mod}+1`);
    await page.keyboard.press(`${mod}+e`);
    await expect(panes).toHaveAttribute('data-mode', 'source');
    await page.keyboard.press(`${mod}+e`);
    await expect(panes).toHaveAttribute('data-mode', 'read');
    await expect(page.locator('.p-formatbar')).toBeHidden();
    await page.locator('.p-modes [data-mode="edit"]').click();
    await expect(page.locator('.p-formatbar')).toBeVisible();
  });

  test('G1 the split divider drags and the preview follows the source', async ({ app, page }) => {
    await app.open('/docs/long.md', long);
    await page.keyboard.press(`${mod}+4`);
    const divider = page.locator('.p-divider');
    const box = await divider.boundingBox();
    await page.mouse.move(box.x + 3, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x - 150, box.y + 200, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => window.docdazi.workbench.prefs.values.split)).not.toBe(0.5);
    await page.evaluate(() => { window.docdazi.view.editor.view.scrollDOM.scrollTop = 3000; });
    await expect.poll(() => page.locator('.p-reader').evaluate((node) => node.scrollTop)).toBeGreaterThan(500);
  });
});

test.describe('G2 rendering', () => {
  test('G2 GFM, alerts, sanitized HTML, highlighting, Mermaid and front matter', async ({ app, page }) => {
    await app.open('/docs/render.md', [
      '---', 'title: Demo', '---', '', '# Title', '',
      '| a | b |', '| - | - |', '| 1 | 2 |', '',
      '- [ ] open task', '- [x] done task', '',
      'Note[^1].', '', '[^1]: The footnote.', '',
      '> [!WARNING]', '> Careful.', '',
      '<div>raw <b>html</b><script>window.bad = 1</script><img src="x" onerror="window.bad = 2"></div>', '',
      '```js', 'const x = 1;', '```', '',
      '```mermaid', 'graph TD; A-->B', '```', '',
    ].join('\n'));
    const doc = page.locator('.p-doc');
    await expect(doc.locator('table')).toHaveCount(1);
    await expect(doc.locator('input.task')).toHaveCount(2);
    await expect(doc.locator('.footnotes')).toContainText('The footnote.');
    await expect(doc.locator('blockquote.alert-warning .alert-title')).toContainText('Warning');
    await expect(doc.locator('script')).toHaveCount(0);
    await expect(doc.locator('b')).toHaveText('html');
    expect(await page.evaluate(() => window.bad)).toBeUndefined();
    await expect(doc.locator('.codeblock .hljs-keyword').first()).toHaveText('const');
    await expect(doc.locator('.codeblock .lang').first()).toHaveText('front matter');
    await expect(doc.locator('.diagram svg')).toHaveCount(1, { timeout: 15000 });
  });

  test('G2 a page with bare file names and domains shows; only www. and scheme links are linked', async ({ app, page }) => {
    await app.open('/docs/first.md', 'first page\n');
    await app.open('/docs/bare.md', 'See README.md and example.com.\n\nAlso www.example.org and https://example.net/a here.\n');
    await expect(page.locator('.p-doc')).toContainText('See README.md and example.com.');
    await expect(page.locator('.p-doc a')).toHaveText(['www.example.org', 'https://example.net/a']);
  });

  test('T8 typing while the page is hidden updates the outline but draws no page until it shows', async ({ app, page }) => {
    await app.open('/docs/hidden.md', '# One\n\ntext\n');
    await page.keyboard.press(`${mod}+2`);
    await page.evaluate(() => {
      window.pageDraws = 0;
      new MutationObserver(() => window.pageDraws++).observe(document.querySelector('.p-doc'), { childList: true });
      const { view } = window.docdazi.view.editor;
      view.dispatch({ changes: { from: view.state.doc.length, insert: '\n## Two `code`\n\nmore\n' } });
    });
    await expect(page.locator('.p-outline .label')).toHaveText(['One', 'Two code']);
    expect(await page.evaluate(() => window.pageDraws)).toBe(0);
    await page.keyboard.press(`${mod}+1`);
    await expect(page.locator('.p-doc h2')).toHaveText('Two code');
    await expect(page.locator('.p-doc')).toContainText('more');
  });

  test('G2 task checkboxes toggle the source', async ({ app, page }) => {
    await app.open('/docs/tasks.md', '- [ ] one\n- [ ] two\n');
    await page.locator('.p-doc input.task').nth(1).click();
    await expect.poll(() => app.docText()).toBe('- [ ] one\n- [x] two\n');
    await expect(page.locator('.p-doc input.task').nth(1)).toBeChecked();
  });

  test('G2 remote images wait for the banner; local images load', async ({ app, page }) => {
    await page.evaluate(() => window.docdazi.platform.writeFile('/docs/pic.png', '', { data: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }));
    await app.open('/docs/images.md', '![local](pic.png)\n\n![remote](https://example.com/r.png)\n');
    await expect(page.locator('.p-doc img[alt="local"]')).toHaveAttribute('src', /^data:image\/gif/);
    await expect(page.locator('.p-doc .image-chip')).toHaveText('remote');
    await expect(page.locator('.p-banner')).toBeVisible();
    await page.route('https://example.com/**', (route) => route.fulfill({ status: 200, contentType: 'image/gif', body: '' }));
    await page.locator('.p-banner-button').click();
    await expect(page.locator('.p-doc img[alt="remote"]')).toHaveAttribute('src', 'https://example.com/r.png');
    await expect(page.locator('.p-banner')).toBeHidden();
  });
});

test.describe('G3 editor', () => {
  test('G3 typing, every format button, shortcuts, list continuation, indent, undo and redo', async ({ app, page }) => {
    await app.open('/docs/edit.md', '');
    await page.keyboard.press(`${mod}+3`);
    await page.locator('.cm-content').click();
    await page.keyboard.type('word');
    await page.keyboard.press('Shift+Home');
    await page.keyboard.press(`${mod}+b`);
    expect(await app.editorText()).toBe('**word**');
    await page.waitForTimeout(600);
    // Italic on text already inside ** markers takes one of them off (wrapSelection, unchanged).
    await page.keyboard.press(`${mod}+i`);
    expect(await app.editorText()).toBe('*word*');
    await page.keyboard.press(`${mod}+z`);
    expect(await app.editorText()).toBe('**word**');
    await page.keyboard.press(`${mod}+y`);
    expect(await app.editorText()).toBe('*word*');

    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('- item');
    await page.keyboard.press('Enter');
    await page.keyboard.type('next');
    expect(await app.editorText()).toContain('- item\n- next');
    await page.keyboard.press('Tab');
    expect(await app.editorText()).toMatch(/\n\s+- next/);
    await page.evaluate(() => window.docdazi.view.editor.view.dispatch({ changes: { from: 0, to: window.docdazi.view.editor.view.state.doc.length, insert: '' } }));
    await page.keyboard.type('> quoted');
    await page.keyboard.press('Enter');
    await page.keyboard.type('more');
    expect(await app.editorText()).toBe('> quoted\n> more');

    const expectations = {
      heading1: /^# /m, heading2: /^## /m, heading3: /^### /m, bold: /\*\*/, italic: /\*/, strikethrough: /~~/, code: /`/,
      link: /\]\(https:\/\/\)/, bulletList: /^- /m, numberedList: /^1\. /m, taskList: /- \[ \] /, quote: /^> /m,
      codeBlock: /```\n\n```/, table: /\| --- \| --- \|/, rule: /^---$/m,
    };
    for (const [action, pattern] of Object.entries(expectations)) {
      await page.evaluate(() => window.docdazi.view.editor.view.dispatch({ changes: { from: 0, to: window.docdazi.view.editor.view.state.doc.length, insert: 'text' }, selection: { anchor: 0, head: 4 } }));
      await page.locator(`.p-formatbar [data-format="${action}"]`).click();
      await expect.poll(() => app.editorText(), { message: action }).toMatch(pattern);
    }
    await page.locator('.p-formatbar [data-format="undo"]').click();
    expect(await app.editorText()).not.toMatch(/^---$/m);
    await page.locator('.p-formatbar [data-format="redo"]').click();
    expect(await app.editorText()).toMatch(/^---$/m);

    // Letters as a keyboard sends them with Shift held: a lowercase k would be Ctrl+K on Windows.
    const shortcuts = [
      [`${mod}+Shift+X`, /~~/], [`${mod}+Shift+K`, /`/], [`${mod}+k`, /\]\(https/], [`${mod}+Shift+7`, /^- /m], [`${mod}+Shift+9`, /^1\. /m],
      [`${mod}+Shift+L`, /- \[ \]/], [`${mod}+'`, /^> /m], [`${mod}+Shift+M`, /```/], [`${mod}+Alt+1`, /^# /m], [`${mod}+Alt+2`, /^## /m],
      [`${mod}+Alt+3`, /^### /m], [`${mod}+Alt+t`, /\| --- \|/],
    ];
    for (const [keys, pattern] of shortcuts) {
      await page.evaluate(() => window.docdazi.view.editor.view.dispatch({ changes: { from: 0, to: window.docdazi.view.editor.view.state.doc.length, insert: 'text' }, selection: { anchor: 0, head: 4 } }));
      await page.locator('.cm-content').focus();
      await page.keyboard.press(keys);
      await expect.poll(() => app.editorText(), { message: keys }).toMatch(pattern);
    }
    await page.evaluate(() => window.docdazi.view.editor.view.dispatch({ changes: { from: 0, to: window.docdazi.view.editor.view.state.doc.length, insert: '## text' }, selection: { anchor: 3 } }));
    await page.keyboard.press(`${mod}+Alt+0`);
    expect(await app.editorText()).toBe('text');
  });

  test('G3 the live editor hides markers away from the caret', async ({ app, page }) => {
    await app.open('/docs/live.md', '# Heading\n\nplain **bold**\n');
    await page.keyboard.press(`${mod}+2`);
    await expect(page.locator('.cm-h1')).toHaveCount(1);
    await expect(page.locator('.cm-content')).not.toContainText('**');
  });
});

test.describe('G4 tabs', () => {
  test('G4 new, cycle, reuse and close tabs', async ({ app, page }) => {
    await app.open('/docs/a.md', '# A\n');
    expect((await app.tabs()).length).toBe(1);
    await page.keyboard.press(`${mod}+t`);
    await expect(page.locator('.p-tabs .tab')).toHaveCount(2);
    await expect(page.locator('.p-doc-title')).toHaveText('New tab');
    await app.open('/docs/b.md', '# B\n');
    await expect(page.locator('.p-tabs .tab')).toHaveCount(2);
    await page.keyboard.press(`${mod}+Tab`);
    await expect(page.locator('.p-doc-title')).toHaveText('a');
    await page.keyboard.press(`${mod}+PageDown`);
    await expect(page.locator('.p-doc-title')).toHaveText('b');
    await page.keyboard.press(`${mod}+PageUp`);
    await expect(page.locator('.p-doc-title')).toHaveText('a');

    await page.keyboard.press(`${mod}+,`);
    await expect(page.locator('#settings')).toBeVisible();
    await page.keyboard.press(`${mod}+w`);
    await expect(page.locator('#settings')).toBeHidden();
    await expect(page.locator('.p-tabs .tab')).toHaveCount(2);
    await page.keyboard.press(`${mod}+f`);
    await expect(page.locator('.p-findbar')).toBeVisible();
    await page.locator('.p-reader').focus();
    await page.keyboard.press(`${mod}+w`);
    await expect(page.locator('.p-findbar')).toBeHidden();
    await expect(page.locator('.p-tabs .tab')).toHaveCount(2);
    await page.keyboard.press(`${mod}+w`);
    await expect(page.locator('.p-tabs .tab-title')).toHaveText(['b']);
    // The last document closes from its own tab, which leaves an empty one.
    await page.locator('.tab-close').click();
    await expect(page.locator('.p-tabs')).toBeHidden();
    await expect(page.locator('.p-doc-title')).toHaveText('New tab');
    await page.keyboard.press(`${mod}+w`);
    await expect.poll(() => page.evaluate(() => window.docdazi.platform.state.closed)).toBe(true);
  });

  test('more tabs than fit: the one in front is in sight, the buttons stay, the wheel moves the others', async ({ app, page }) => {
    for (let i = 0; i < 14; i++) await app.open(`/docs/t${i}.md`, 'x', { newTab: true });
    const tab = (name) => page.locator('.p-tabs .tab', { has: page.getByText(name, { exact: true }) });
    await expect(tab('t13')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.p-all-tabs')).toBeInViewport({ ratio: 1 });
    await tab('t13').hover();
    await page.mouse.wheel(0, -5000);
    await expect(tab('t0')).toBeInViewport({ ratio: 1 });
    await expect(tab('t13')).not.toBeInViewport();
  });

  test('G4 D9 middle click closes a tab through the save question', async ({ app, page }) => {
    await page.locator('#new-button').click();
    await page.keyboard.type('draft text');
    await page.keyboard.press(`${mod}+t`);
    let asked = 0;
    page.on('dialog', (dialog) => { asked++; dialog.dismiss(); });
    await page.locator('.p-tabs .tab').first().click({ button: 'middle' });
    await expect.poll(() => asked).toBe(2);
    await expect(page.locator('.p-tabs .tab')).toHaveCount(2);
  });

  test('G4 each tab keeps its mode, scroll and undo history', async ({ app, page }) => {
    await app.open('/docs/long.md', long);
    await page.locator('.p-reader').evaluate((node) => { node.scrollTop = 1500; });
    await page.waitForTimeout(100);
    await page.keyboard.press(`${mod}+t`);
    await app.open('/docs/b.md', 'beta');
    await page.keyboard.press(`${mod}+3`);
    await page.locator('.cm-content').click();
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await page.locator('.p-tabs .tab').first().click();
    await expect(page.locator('.p-views')).toHaveAttribute('data-mode', 'read');
    await expect.poll(() => page.locator('.p-reader').evaluate((node) => node.scrollTop)).toBeGreaterThan(1400);
    await page.locator('.p-tabs .tab').nth(1).click();
    await expect(page.locator('.p-views')).toHaveAttribute('data-mode', 'source');
    await page.locator('.cm-content').focus();
    await page.keyboard.press(`${mod}+z`);
    expect(await app.editorText()).toBe('beta');
  });
});
