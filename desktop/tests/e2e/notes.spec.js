import { test, expect, mod } from './fixtures.js';

const ws = { '/ws/README.md': '# Read me\n\nSee [[Plan]] and [[Missing note|a new one]].\n', '/ws/docs/Plan.md': '# Plan\n\nBack to [[README]].\n', '/ws/docs/api.md': '# API\n\nnothing\n', '/ws/src/long.py': Array.from({ length: 900 }, (_, i) => `line_${i} = ${i}`).join('\n') };

async function openFolder(app, page, files = ws) {
  for (const [path, text] of Object.entries(files)) await app.write(path, text);
  await page.evaluate(() => window.docdazi.workbench.openFolder('/ws'));
  await expect(page.locator('#workspace-tree .tree-row').first()).toBeVisible();
}

const title = (page) => page.locator('.p-doc-title');
const picker = (page) => page.locator('.picker');
const row = (page) => picker(page).locator('.picker-row');
const paste = (page, data) => page.locator('.cm-content').evaluate(async (node, { text, image }) => {
  const transfer = new DataTransfer();
  if (text) transfer.setData('text/plain', text);
  if (image) transfer.items.add(new File([Uint8Array.from(atob(image), (c) => c.charCodeAt(0))], 'image.png', { type: 'image/png' }));
  node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
}, data);
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('3.1 quick open finds files by a few letters; arrows and Enter choose, Escape closes', async ({ app, page }) => {
  await openFolder(app, page);
  await page.keyboard.press('Control+Alt+p');
  await expect(picker(page).locator('input')).toBeFocused();
  await page.keyboard.type('pla');
  await expect(row(page).first()).toContainText('Plan.md');
  await page.keyboard.press('Enter');
  await expect(picker(page)).toHaveCount(0);
  await expect(title(page)).toHaveText('Plan');
  await page.keyboard.press('Control+Alt+p');
  await page.keyboard.type('zzz');
  await expect(picker(page)).toContainText('Nothing matches.');
  await page.keyboard.press('Escape');
  await expect(picker(page)).toHaveCount(0);
  await page.keyboard.press('Control+Alt+p');
  await page.keyboard.type('.');
  await expect(row(page).nth(1)).toBeVisible();
  const second = await row(page).nth(1).locator('.name').textContent();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(title(page)).toHaveText(second.replace(/\.md$/, ''));
});

test('3.2 search in the folder shows lines and goes to the one chosen, on every kind of page', async ({ app, page }) => {
  await openFolder(app, page);
  await page.keyboard.press('Control+Alt+Shift+f');
  await expect(picker(page)).toContainText('Type at least two letters.');
  await page.keyboard.type('LINE_700');
  await expect(row(page)).toHaveText(['long.py:701 line_700 = 700']);
  await expect(row(page).locator('b')).toHaveText('line_700');
  await page.keyboard.press('Enter');
  await expect(title(page)).toHaveText('long');
  const at = () => page.evaluate(() => {
    const reader = document.querySelector('.p-reader');
    const walker = document.createTreeWalker(reader, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const i = node.data.indexOf('line_700');
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(node, i); range.setEnd(node, i + 8);
      return range.getBoundingClientRect().top - reader.getBoundingClientRect().top;
    }
    return null;
  });
  await expect.poll(at).toBeGreaterThan(5);
  expect(await at()).toBeLessThan(40);
  // Already open and in the source: the editor goes there.
  await page.keyboard.press(`${mod}+3`);
  await page.keyboard.press('Control+Alt+Shift+f');
  await page.keyboard.type('line_300 ');
  await expect(row(page)).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => window.docdazi.view.editor.topLine())).toBe(300);
});

test('3.2 a long plain text goes to the line too', async ({ app, page }) => {
  await openFolder(app, page, { '/ws/notes.txt': Array.from({ length: 3000 }, (_, i) => `note ${i} ${'word '.repeat(i % 60)}`).join('\n') });
  await page.evaluate(() => window.docdazi.workbench.openPath('/ws/notes.txt', { line: 2000 }));
  await expect.poll(() => page.evaluate(() => {
    const { top, left } = document.querySelector('.p-reader').getBoundingClientRect();
    const box = document.querySelector('.plain').getBoundingClientRect();
    const range = document.caretRangeFromPoint(Math.max(left, box.left) + 2, top + 28);
    return range.startContainer.data.slice(0, range.startOffset + 9).split('\n').pop();
  })).toBe('note 2000');
});

test.describe('3.3 wiki links', () => {
  test('open notes from the page and with Ctrl+click in the editor; a missing one is created', async ({ app, page }) => {
    await openFolder(app, page);
    await app.open('/ws/README.md');
    await page.locator('.p-doc a.wiki', { hasText: 'Plan' }).click();
    await expect(title(page)).toHaveText('Plan');
    await page.keyboard.press(`${mod}+2`);
    await page.locator('.cm-wiki', { hasText: 'README' }).click({ modifiers: [mod] });
    await expect(title(page)).toHaveText('README');
    const asked = page.waitForEvent('dialog');
    const click = page.locator('.p-doc a.wiki', { hasText: 'a new one' }).click();
    const dialog = await asked;
    expect(dialog.message()).toContain('“Missing note” does not exist yet');
    expect(dialog.message()).toContain('Create Missing note.md in ws?');
    await dialog.accept();
    await click;
    await expect(title(page)).toHaveText('Missing note');
    expect(await app.file('/ws/Missing note.md')).toBe('# Missing note\n\n');
  });

  test('the sidebar lists where a document is mentioned and opens that line', async ({ app, page }) => {
    await openFolder(app, page);
    await app.open('/ws/docs/Plan.md');
    await page.locator('#mentions-block .disclosure').click();
    await expect(page.locator('.mention-row')).toHaveText(['READMESee [[Plan]] and [[Missing note|a new one]].']);
    await page.locator('.mention-row').click();
    await expect(title(page)).toHaveText('README');
    await expect(page.locator('.mention-row .name')).toHaveText(['Plan']);
    await app.open('/ws/docs/api.md');
    await expect(page.locator('#mentions-block')).toHaveCount(0);
  });
});

test('3.4 an earlier version is compared and put back, and that can be undone', async ({ app, page }) => {
  await app.open('/ws/a.md', 'one\ntwo\nthree\n');
  await page.evaluate(() => window.docdazi.platform.invoke('keep_version', { path: '/ws/a.md', text: 'one\n2\nthree\n' }));
  await title(page).click({ button: 'right' });
  await page.locator('#context-menu').getByText('Version History…').click();
  await expect(page.locator('.diff-line')).toHaveText(['−2', '+two']);
  await page.locator('#history').getByText('Only changes').click();
  await expect(page.locator('.diff-line')).toHaveCount(5);
  await page.locator('#history-restore').click();
  await expect(page.locator('#history')).toHaveCount(0);
  await expect.poll(() => app.file('/ws/a.md')).toBe('one\n2\nthree\n');
  await expect(page.locator('.p-doc')).toContainText('one 2 three', { useInnerText: true });
  const kept = await page.evaluate(() => window.docdazi.platform.core.versions.get('/ws/a.md').map((v) => v.text));
  expect(kept[0]).toBe('one\ntwo\nthree\n');
  await page.keyboard.press(`${mod}+3`);
  await expect(page.locator('.cm-content')).toBeFocused();
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => app.docText()).toBe('one\ntwo\nthree\n');
});

test('3.5 all tabs: filter, go, close', async ({ app, page }) => {
  await app.open('/ws/alpha.md', 'a');
  await app.open('/ws/beta.md', 'b', { newTab: true });
  await app.open('/ws/gamma.md', 'c', { newTab: true });
  await page.locator('.p-all-tabs').click();
  await expect(row(page)).toHaveCount(3);
  await expect(row(page).nth(2)).toHaveClass(/selected/);
  await expect(picker(page).locator('.count')).toHaveText('3 tabs');
  await row(page).nth(1).hover();
  await row(page).nth(1).locator('.picker-close').click();
  await expect(row(page)).toHaveCount(2);
  await picker(page).locator('input').fill('alp');
  await page.keyboard.press('Enter');
  await expect(title(page)).toHaveText('alpha');
  // From the editor too, where CodeMirror has a use for the same keys.
  await page.keyboard.press(`${mod}+3`);
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+Shift+Backslash');
  await expect(picker(page)).toBeVisible();
});

test('3.6 a file opens where reading stopped, and stays there visit after visit', async ({ app, page }) => {
  const text = Array.from({ length: 120 }, (_, i) => `## Part ${i}\n\nText of part ${i}.\n`).join('\n');
  await app.open('/ws/book.md', text);
  await app.open('/ws/other.md', 'x', { newTab: true });
  await page.evaluate(() => window.docdazi.workbench.openPath('/ws/book.md'));
  const top = () => page.evaluate(() => {
    const edge = document.querySelector('.p-reader').getBoundingClientRect().top;
    return [...document.querySelectorAll('.p-doc h2')].find((h) => h.getBoundingClientRect().top >= edge).textContent;
  });
  await page.evaluate(() => { document.querySelector('.p-reader').scrollTop = 4000; });
  const place = await top();
  for (let visit = 0; visit < 3; visit++) {
    await page.waitForTimeout(100);
    // Closed before scrolling has rested.
    await page.keyboard.press(`${mod}+w`);
    await expect(title(page)).toHaveText('other');
    await page.evaluate(() => window.docdazi.workbench.openPath('/ws/book.md', { newTab: true }));
    await expect(title(page)).toHaveText('book');
    const line = (name) => Number(name.split(' ')[1]);
    await expect.poll(async () => Math.abs(line(await top()) - line(place))).toBeLessThanOrEqual(1);
  }
});

test.describe('3.7 pasting', () => {
  test('an address over text makes a link; plain text and other files paste as they are', async ({ app, page }) => {
    await app.open('/ws/a.md', 'read this');
    await page.keyboard.press(`${mod}+3`);
    await page.locator('.cm-content').click();
    await page.keyboard.press(`${mod}+a`);
    await paste(page, { text: ' https://example.com/a_b ' });
    await expect.poll(() => app.docText()).toBe('[read this](https://example.com/a_b)');
    await page.keyboard.press(`${mod}+a`);
    await paste(page, { text: 'two words' });
    await expect.poll(() => app.docText()).toBe('two words');
    await app.write('/ws/a.txt', 'plain');
    await page.evaluate(() => window.docdazi.workbench.openPath('/ws/a.txt', { newTab: true }));
    await expect(page.locator('.tab')).toHaveCount(2);
    await page.keyboard.press(`${mod}+3`);
    await page.locator('.cm-content').click();
    await page.keyboard.press(`${mod}+a`);
    await paste(page, { text: 'https://example.com' });
    await expect.poll(() => app.docText()).toBe('https://example.com');
  });

  test('an image is kept in assets and shown; an unsaved note says why it cannot', async ({ app, page }) => {
    await app.open('/ws/a.md', '');
    await page.keyboard.press(`${mod}+3`);
    await page.locator('.cm-content').click();
    await paste(page, { image: png });
    await expect.poll(() => app.docText()).toBe('![](assets/pasted.png)');
    await page.keyboard.press(`${mod}+1`);
    await expect.poll(() => page.locator('.p-doc img').evaluate((img) => img.naturalWidth)).toBe(1);
    await page.keyboard.press(`${mod}+n`);
    await expect(page.locator('.cm-content')).toBeVisible();
    await paste(page, { image: png });
    await expect(page.locator('#toast')).toContainText('Save the document before adding images');
  });

  test('a dropped image goes in at the line being read', async ({ app, page }) => {
    await app.open('/ws/a.md', 'text\n');
    await page.evaluate((data) => {
      window.docdazi.platform.writeFile('/ws/img/my pic (1).png', '', { data });
      window.docdazi.platform.drop(['/ws/img/my pic (1).png']);
    }, `data:image/png;base64,${png}`);
    await expect.poll(() => app.docText()).toBe('![my pic (1)](img/my%20pic%20%281%29.png)text\n');
    await expect(title(page)).toHaveText('a');
  });
});

test.describe('3.13 files', () => {
  test('favorites are kept, listed and marked in the tree', async ({ app, page }) => {
    await openFolder(app, page);
    const file = page.locator('#workspace-tree .file', { hasText: 'README' });
    await file.click({ button: 'right' });
    await page.locator('#context-menu').getByText('Add to Favorites').click();
    await expect(page.locator('#favorites .recent-row')).toHaveText(['README']);
    await expect(file.locator('.star')).toBeVisible();
    await page.locator('#favorites .recent-row').click();
    await expect(title(page)).toHaveText('README');
    await page.locator('#favorites .recent-row').click({ button: 'right' });
    await page.locator('#context-menu').getByText('Remove from Favorites').click();
    await expect(page.locator('#favorites-block')).toHaveCount(0);
  });

  test('the menu of a file opens it beside and duplicates it; that of a folder makes it the working one', async ({ app, page }) => {
    await openFolder(app, page);
    await app.open('/ws/README.md');
    await page.locator('#workspace-tree .file', { hasText: 'api' }).click({ button: 'right' });
    await page.locator('#context-menu').getByText('Open on the Right').click();
    await expect(page.locator('.p-main')).toHaveCount(2);
    await expect(page.locator('.p-main').nth(1).locator('.p-doc-title')).toHaveText('api');
    await page.locator('#workspace-tree .file', { hasText: 'api' }).click({ button: 'right' });
    await page.locator('#context-menu').getByText('Duplicate').click();
    await expect(page.locator('#workspace-tree .file', { hasText: 'api copy' })).toBeVisible();
    await page.locator('#workspace-tree .folder', { hasText: 'docs' }).click({ button: 'right' });
    await page.locator('#context-menu').getByText('Use as Working Folder').click();
    await expect(page.locator('#workspace-name')).toHaveText('docs');
  });

  test('recent files are removed one by one or all at once', async ({ app, page }) => {
    for (const name of ['a', 'b', 'c']) await app.open(`/ws/${name}.md`, name);
    await page.locator('#recent-block .disclosure').click();
    await page.locator('.recent-row', { hasText: 'b.md' }).click({ button: 'right' });
    await page.locator('#context-menu').getByText('Remove from Recents').click();
    await expect(page.locator('#recent .recent-row')).toHaveText(['c.md', 'a.md']);
    await page.locator('#recent-clear').click();
    await expect(page.locator('#recent-block')).toHaveCount(0);
  });

  test('the title, or the tab in front, shows where the file lives', async ({ app, page }) => {
    await app.open('/ws/docs/a.md', 'a');
    await title(page).click();
    await expect(page.locator('#file-place li')).toHaveText(['ws', 'docs', 'a.md']);
    await page.keyboard.press('Escape');
    await expect(page.locator('#file-place')).toBeHidden();
    await app.open('/ws/b.md', 'b', { newTab: true });
    await page.locator('.tab', { hasText: 'a' }).first().click();
    await expect(title(page)).toHaveText('a');
    await expect(page.locator('#file-place')).toBeHidden();
    await page.locator('.tab.active').click();
    await expect(page.locator('#file-place .path')).toHaveText('/ws/docs/a.md');
  });
});
