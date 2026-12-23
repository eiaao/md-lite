import { test, expect } from './fixtures.js';

const title = (page) => page.locator('.p-doc-title');

test.describe('1.5 file types', () => {
  test('code is read highlighted and edited as source, without Markdown controls', async ({ app, page }) => {
    await app.open('/docs/query.sql', 'SELECT 1 -- *x*\n', { newTab: true }).catch(() => {});
    await expect(title(page)).toHaveText('query');
    await expect(page.locator('.p-toolbar .ext')).toHaveText('.sql');
    await expect(page.locator('.p-doc .codeblock .lang')).toHaveText('sql');
    await expect(page.locator('.p-doc .hljs-keyword')).toHaveText('SELECT');
    await expect(page.locator('.p-stat-lines')).toHaveText('2 lines');
    await expect(page.locator('.p-stat-kind')).toHaveText('SQL');
    await expect(page.locator('.p-modes [data-mode="edit"]')).toBeHidden();
    // Ctrl+2 and Ctrl+E mean the source; bold does nothing.
    await page.keyboard.press('ControlOrMeta+2');
    await expect(page.locator('.p-mode-label')).toHaveText('SOURCE');
    await expect(page.locator('.p-formatbar')).toBeHidden();
    const keyword = page.locator('.cm-line span', { hasText: 'SELECT' }).first();
    expect(await keyword.evaluate((node) => getComputedStyle(node).color)).not.toBe(await page.locator('.cm-content').evaluate((node) => getComputedStyle(node).color));
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+b');
    expect(await app.editorText()).toBe('SELECT 1 -- *x*\n');
    await page.keyboard.press('ControlOrMeta+e');
    await expect(page.locator('.p-mode-label')).toHaveText('READING');
    await page.keyboard.press('ControlOrMeta+b');
    await expect(page.locator('.p-mode-label')).toHaveText('READING');
  });

  test('text is shown as written, a CSV as a table that follows the source', async ({ app, page }) => {
    await app.write('/docs/n.txt', '# not a title\n**plain**\n');
    await page.evaluate(() => window.docdazi.workbench.openPath('/docs/n.txt'));
    await expect(page.locator('.p-doc .plain')).toHaveText('# not a title\n**plain**\n');
    await expect(page.locator('.p-stat-words')).toHaveText('5 words');
    await app.write('/docs/p.csv', 'name,age\nAda,36\n');
    await page.evaluate(() => window.docdazi.workbench.openPath('/docs/p.csv'));
    await expect(page.locator('.p-doc td')).toHaveText(['Ada', '36']);
    await page.keyboard.press('ControlOrMeta+4');
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('Grace,85');
    await expect(page.locator('.p-doc td')).toHaveText(['Ada', '36', 'Grace', '85']);
    await expect.poll(() => app.file('/docs/p.csv')).toBe('name,age\nAda,36\nGrace,85');
    // Each tab shows the icon of its own kind.
    const icons = await page.locator('.p-tabs .tab > svg').evaluateAll((all) => all.map((svg) => svg.innerHTML));
    expect(new Set(icons).size).toBe(icons.length);
  });

  test('1.7 minified JSON is indented on the page only', async ({ app, page }) => {
    const text = JSON.stringify({ z: 1, a: ['x'.repeat(220)] });
    await app.write('/docs/d.json', text);
    await page.evaluate(() => window.docdazi.workbench.openPath('/docs/d.json'));
    await expect(page.locator('.p-doc code')).toContainText('{\n  "z": 1,\n  "a": [');
    expect(await app.docText()).toBe(text);
  });

  test('1.8 Save As keeps the extension; saving a note as another kind keeps its history', async ({ app, page }) => {
    const offered = [];
    let answer = null;
    page.on('dialog', async (dialog) => { offered.push(dialog.defaultValue()); await (answer ? dialog.accept(answer) : dialog.dismiss()); });
    await app.write('/docs/Makefile', 'all:\n');
    await app.write('/docs/run.sh', 'echo\n');
    for (const path of ['/docs/run.sh', '/docs/Makefile']) {
      await page.evaluate((p) => window.docdazi.workbench.openPath(p), path);
      await expect(title(page)).toHaveText(path.split('/').pop().replace('.sh', ''));
      await page.keyboard.press('ControlOrMeta+Shift+s');
    }
    await page.keyboard.press('ControlOrMeta+n');
    await page.keyboard.type('echo hi');
    answer = '/docs/new.sh';
    await page.keyboard.press('ControlOrMeta+s');
    await expect(page.locator('.p-stat-kind')).toHaveText('SHELL');
    await expect(page.locator('.p-mode-label')).toHaveText('SOURCE');
    expect(offered).toEqual(['run.sh', 'Makefile', 'New note.md']);
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+z');
    expect(await app.editorText()).not.toContain('echo hi');
  });

  test('a link to another kind of file opens it', async ({ app, page }) => {
    await app.write('/docs/a b.yml', 'k: v\n');
    await app.open('/docs/links.md', '[config](<a b.yml>)\n');
    await page.locator('.p-doc a').click();
    await expect(title(page)).toHaveText('a b');
  });
});

test.describe('1.6 logs', () => {
  const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n') + '\n';
  const change = (page, text) => page.evaluate((t) => window.docdazi.platform.externalWrite('/docs/s.log', t), text);
  const atEnd = (page) => page.locator('.p-reader').evaluate((r) => r.scrollTop + r.clientHeight >= r.scrollHeight - 40);

  test('only read, and follows new lines while the reader is at the end', async ({ app, page }) => {
    await app.write('/docs/s.log', lines(300));
    await page.evaluate(() => window.docdazi.workbench.openPath('/docs/s.log'));
    await expect(page.locator('.p-doc .plain.log')).toContainText('line 299');
    await expect.poll(() => atEnd(page)).toBe(true);
    await expect(page.locator('.p-modes')).toBeHidden();
    for (const key of ['2', '3', '4', 'e']) await page.keyboard.press(`ControlOrMeta+${key}`);
    await expect(page.locator('.p-mode-label')).toHaveText('READING');

    await change(page, lines(400));
    await expect(page.locator('.p-doc .plain.log')).toContainText('line 399');
    await expect.poll(() => atEnd(page)).toBe(true);

    // Scrolled up: new lines arrive without moving the page; back at the end it follows again.
    await page.locator('.p-reader').evaluate((r) => { r.scrollTop = 200; });
    await expect.poll(() => page.evaluate(() => window.docdazi.workbench.tab.followsEnd)).toBe(false);
    await change(page, lines(500));
    await expect(page.locator('.p-doc .plain.log')).toContainText('line 499');
    expect(await page.locator('.p-reader').evaluate((r) => r.scrollTop)).toBe(200);
    await page.locator('.p-reader').evaluate((r) => { r.scrollTop = r.scrollHeight; });
    await expect.poll(() => page.evaluate(() => window.docdazi.workbench.tab.followsEnd)).toBe(true);

    // Truncated by rotation, then growing again.
    await change(page, 'fresh\n');
    await expect(page.locator('.p-doc .plain.log')).toHaveText('fresh\n');
    await change(page, 'fresh\n' + lines(200));
    await expect.poll(() => atEnd(page)).toBe(true);
  });

  test('find reaches lines far off the screen, past long wrapped ones', async ({ app, page }) => {
    const long = Array.from({ length: 3000 }, (_, i) => (i % 900 === 450 ? `needle ${i}` : `line ${i} ${'word '.repeat(i % 60)}`)).join('\n');
    await app.write('/docs/s.log', long);
    await page.evaluate(() => window.docdazi.workbench.openPath('/docs/s.log'));
    await expect(title(page)).toHaveText('s');
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type('needle');
    for (const at of [450, 1350, 2250, 450]) {
      await page.keyboard.press('Enter');
      await expect.poll(() => page.evaluate(() => {
        const range = [...CSS.highlights.get('find')][0];
        const box = range.getBoundingClientRect(), view = document.querySelector('.p-reader').getBoundingClientRect();
        return box.top >= view.top && box.bottom <= view.bottom ? range.startContainer.data.slice(range.startOffset).split('\n')[0] : 'off screen';
      })).toBe(`needle ${at}`);
    }
  });

  test('a deleted log is not written back by Ctrl+S, and is read again when it returns', async ({ app, page }) => {
    await app.write('/docs/s.log', 'old\n');
    await page.evaluate(() => window.docdazi.workbench.openPath('/docs/s.log'));
    await expect(title(page)).toHaveText('s');
    await page.evaluate(() => window.docdazi.platform.externalDelete('/docs/s.log'));
    await page.keyboard.press('ControlOrMeta+s');
    await page.waitForTimeout(100);
    expect(await app.file('/docs/s.log')).toBe(null);
    await change(page, 'new\n');
    await expect(page.locator('.p-doc .plain.log')).toHaveText('new\n');
  });

  test('many changes in a row take few reads and end at the newest text', async ({ app, page }) => {
    await app.write('/docs/s.log', 'x\n');
    await page.evaluate(() => window.docdazi.workbench.openPath('/docs/s.log'));
    await expect(title(page)).toHaveText('s');
    const reads = await page.evaluate(async () => {
      const { platform } = window.docdazi;
      const count = () => platform.state.calls.filter((call) => call.cmd === 'read_document').length;
      const before = count();
      platform.hold('read_document');
      for (let i = 0; i < 30; i++) { platform.externalWrite('/docs/s.log', `v${i}\n`); await new Promise((r) => setTimeout(r)); }
      platform.resume('read_document');
      return new Promise((r) => setTimeout(() => r(count() - before), 200));
    });
    await expect(page.locator('.p-doc .plain.log')).toHaveText('v29\n');
    expect(reads).toBeLessThanOrEqual(2);
  });
});

test('Caps Lock: Ctrl+Shift+K is still code and Ctrl+Shift+Z still redo', async ({ app, page }) => {
  await app.open('/docs/caps.md', 'word');
  await page.keyboard.press('ControlOrMeta+3');
  await page.locator('.cm-content').click();
  const press = (key) => page.evaluate((k) => document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown',
    { key: k, code: `Key${k.toUpperCase()}`, keyCode: k.toUpperCase().charCodeAt(0), ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })), key);
  await page.keyboard.press('ControlOrMeta+a');
  await press('k');
  expect(await app.editorText()).toBe('`word`');
  await page.keyboard.press('ControlOrMeta+z');
  expect(await app.editorText()).toBe('word');
  await press('z');
  expect(await app.editorText()).toBe('`word`');
});
