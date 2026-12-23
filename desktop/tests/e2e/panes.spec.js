import { test, expect, mod } from './fixtures.js';

const pane = (page, index) => page.locator('.p-main').nth(index);
const title = (page, index) => pane(page, index).locator('.p-doc-title');
const titles = (page, index) => pane(page, index).locator('.tab-title');
const parts = (word, n = 60) => Array.from({ length: n }, (_, i) => `## ${word} ${i}\n\n${'Words to read here. '.repeat(20)}`).join('\n\n');

async function openAll(app, page, files) {
  for (const [path, text] of Object.entries(files)) {
    await app.write(path, text);
    await page.evaluate((p) => window.docdazi.workbench.openPath(p, { newTab: true }), path);
  }
  // The welcome tab made room for nothing here; it goes.
  await page.locator('.tab').first().click({ button: 'middle' });
  await expect(page.locator('.tab')).toHaveCount(Object.keys(files).length);
}

async function drag(page, from, to, { drop = true } = {}) {
  const box = await from.boundingBox();
  await page.mouse.move(box.x + 30, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  if (drop) await page.mouse.up();
}

async function at(locator, ratio) {
  const box = await locator.boundingBox();
  return { x: box.x + box.width * ratio, y: box.y + box.height / 2 };
}

/** The first heading below the top of a pane's page. */
const reading = (page, index) => pane(page, index).evaluate((node) => {
  const top = node.querySelector('.p-reader').getBoundingClientRect().top;
  return [...node.querySelectorAll('.p-doc h2')].find((h) => h.getBoundingClientRect().top >= top - 1)?.textContent;
});

test.describe('1.2 two panes', () => {
  test('a moved tab keeps undo and takes the keyboard; both panes draw their own document', async ({ app, page }) => {
    await openAll(app, page, { '/docs/a.md': 'alpha', '/docs/b.md': 'beta' });
    await page.keyboard.press(`${mod}+4`);
    await pane(page, 0).locator('.cm-content').click();
    await page.keyboard.press(`${mod}+End`);
    await page.keyboard.type(' one');
    await page.keyboard.press(`${mod}+Alt+ArrowRight`);
    await expect(page.locator('.p-main')).toHaveCount(2);
    await expect(title(page, 0)).toHaveText('a');
    await expect(title(page, 1)).toHaveText('b');
    await expect(pane(page, 1)).toHaveClass(/focused/);
    await page.keyboard.press(`${mod}+End`);
    await page.keyboard.type(' two');
    await expect(pane(page, 1).locator('.p-doc')).toHaveText('beta one two');
    await expect(pane(page, 0).locator('.p-doc')).toHaveText('alpha');
    await page.keyboard.press(`${mod}+z`);
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(() => app.editorText()).toBe('beta');
    expect(await page.evaluate(() => window.docdazi.workbench.tabs.map((tab) => tab.doc.text))).toEqual(['alpha', 'beta']);

    // Clicking the other pane makes it the one the shortcuts mean.
    await pane(page, 0).locator('.p-doc').click();
    await page.keyboard.press(`${mod}+3`);
    await expect(pane(page, 0).locator('.p-mode-label')).toHaveText('SOURCE');
    await expect(pane(page, 1).locator('.p-mode-label')).toHaveText('SPLIT');
    await expect(page).toHaveTitle('a — DocDazi');

    await page.keyboard.press(`${mod}+Alt+w`);
    await expect(page.locator('.p-main')).toHaveCount(1);
    await expect(titles(page, 0)).toHaveText(['b', 'a']);
    await expect(title(page, 0)).toHaveText('a');
    await page.keyboard.type('x');
    await expect.poll(() => app.editorText()).toBe('xalpha');
  });

  test('the place being read stays when the pane narrows, and when its tab moves', async ({ app, page }) => {
    await openAll(app, page, { '/docs/a.md': parts('First'), '/docs/b.md': parts('Second') });
    await page.locator('.p-reader').evaluate((node) => { node.scrollTop = node.querySelectorAll('h2')[30].offsetTop; });
    const before = await reading(page, 0);
    await page.waitForTimeout(100);
    await page.keyboard.press(`${mod}+Alt+ArrowRight`);
    await expect(page.locator('.p-main')).toHaveCount(2);
    await expect.poll(() => reading(page, 1)).toBe(before);
    // The pane that stays, narrowed by a new one.
    await page.keyboard.press(`${mod}+Alt+w`);
    await expect(page.locator('.p-main')).toHaveCount(1);
    await expect.poll(() => reading(page, 0)).toBe(before);
    await page.evaluate(() => { const { workbench } = window.docdazi; workbench.moveTab(workbench.tabs.find((tab) => tab !== workbench.tab), { side: 'left' }); });
    await expect(page.locator('.p-main')).toHaveCount(2);
    await page.waitForTimeout(200);
    expect(await reading(page, 1)).toBe(before);
  });

  test('find marks, heading links and the outline belong to their pane', async ({ app, page }) => {
    // Wide enough for the outline in both panes.
    await page.setViewportSize({ width: 1600, height: 800 });
    const text = `[jump](#far-away)\n\nneedle\n\n${'filler\n\n'.repeat(80)}## Far away\n`;
    await openAll(app, page, { '/docs/a.md': text, '/docs/b.md': text });
    await page.keyboard.press(`${mod}+Alt+ArrowRight`);
    for (const index of [0, 1]) {
      await pane(page, index).locator('.p-doc p').nth(2).click();
      await page.keyboard.press(`${mod}+f`);
      await expect(pane(page, index).locator('.p-find-input')).toBeFocused();
      await page.keyboard.type('needle');
      await page.keyboard.press('Enter');
    }
    const marks = () => page.evaluate(() => [...(CSS.highlights.get('find') ?? [])].map((range) => [...document.querySelectorAll('.p-main')].indexOf(range.startContainer.parentElement.closest('.p-main'))).sort());
    await expect.poll(marks).toEqual([0, 1]);
    await pane(page, 0).locator('.p-find-close').click();
    await expect.poll(marks).toEqual([1]);

    await pane(page, 1).locator('.p-doc a').click();
    await expect.poll(() => pane(page, 1).locator('.p-reader').evaluate((node) => node.scrollTop)).toBeGreaterThan(500);
    expect(await pane(page, 0).locator('.p-reader').evaluate((node) => node.scrollTop)).toBe(0);
    await pane(page, 0).locator('.p-doc p').nth(2).click();
    await pane(page, 0).locator('.p-outline .outline-row').click();
    await expect.poll(() => pane(page, 0).locator('.p-reader').evaluate((node) => node.scrollTop)).toBeGreaterThan(500);
  });

  test('the divider is dragged and remembered; focus mode shows the focused pane alone', async ({ app, page }) => {
    await openAll(app, page, { '/docs/a.md': parts('First'), '/docs/b.md': parts('Second') });
    await page.keyboard.press(`${mod}+Alt+ArrowRight`);
    const width = async (index) => (await pane(page, index).boundingBox()).width;
    const start = await width(0);
    const from = await at(page.locator('#pane-divider'), 0.5);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 120, from.y, { steps: 4 });
    await page.mouse.up();
    expect(await width(0)).toBeGreaterThan(start + 100);
    await expect.poll(() => page.evaluate(async () => (await window.docdazi.platform.invoke('get_prefs')).values.paneRatio)).toBeGreaterThan(0.55);

    await pane(page, 0).locator('.p-reader').evaluate((node) => { node.scrollTop = 900; });
    await page.keyboard.press(`${mod}+Shift+f`);
    await expect(pane(page, 0)).toBeHidden();
    await expect(pane(page, 1)).toBeVisible();
    await page.keyboard.press(`${mod}+Shift+f`);
    await expect(pane(page, 0)).toBeVisible();
    expect(await pane(page, 0).locator('.p-reader').evaluate((node) => node.scrollTop)).toBeGreaterThan(600);
  });

  test('every control stays inside a narrow pane', async ({ app, page }) => {
    await page.setViewportSize({ width: 720, height: 480 });
    await openAll(app, page, { '/docs/a long name for a file.md': 'alpha', '/docs/b.md': 'beta' });
    await page.keyboard.press(`${mod}+Alt+ArrowRight`);
    for (const index of [0, 1]) {
      const outside = await pane(page, index).evaluate((node) => {
        const box = node.getBoundingClientRect();
        return [...node.querySelectorAll('.p-toolbar button, .p-status > span')].filter((item) => {
          const at = item.getBoundingClientRect();
          return at.width && (at.left < box.left - 1 || at.right > box.right + 1);
        }).map((item) => item.className);
      });
      expect(outside).toEqual([]);
    }
  });
});

test.describe('1.3 dragging', () => {
  test('a tab dropped on an edge opens beside, in the middle joins; the place is shown first', async ({ app, page }) => {
    await openAll(app, page, { '/docs/a.md': 'alpha', '/docs/b.md': 'beta' });
    const views = page.locator('.p-body');
    await drag(page, page.locator('.tab', { hasText: 'a' }).first(), await at(views, 0.1), { drop: false });
    await expect(page.locator('.p-drop')).toHaveAttribute('data-side', 'left');
    await expect(page.locator('.p-drop')).toHaveText('Open on the left');
    await expect(page.locator('#drag-ghost')).toHaveText('a');
    const right = await at(views, 0.9);
    await page.mouse.move(right.x, right.y);
    await expect(page.locator('.p-drop')).toHaveAttribute('data-side', 'right');
    await page.mouse.up();
    await expect(page.locator('.p-drop, #drag-ghost')).toHaveCount(0);
    await expect(title(page, 0)).toHaveText('b');
    await expect(title(page, 1)).toHaveText('a');

    await drag(page, pane(page, 1).locator('.tab'), await at(pane(page, 0).locator('.p-views'), 0.9), { drop: false });
    await expect(page.locator('.p-drop')).toHaveText('Open here in a tab');
    await page.mouse.up();
    await expect(page.locator('.p-main')).toHaveCount(1);
    await expect(titles(page, 0)).toHaveText(['b', 'a']);
  });

  test('tabs change order on the strip; Escape calls a drag off', async ({ app, page }) => {
    await openAll(app, page, { '/docs/a.md': 'alpha', '/docs/b.md': 'beta', '/docs/c.md': 'gamma' });
    const tab = (name) => page.locator('.tab', { hasText: name });
    await drag(page, tab('c'), await at(tab('a'), 0.5), { drop: false });
    await expect(tab('a')).toHaveClass(/drop-before/);
    await page.mouse.up();
    await expect(titles(page, 0)).toHaveText(['c', 'a', 'b']);
    await expect(title(page, 0)).toHaveText('c');

    await drag(page, tab('a'), await at(page.locator('.p-views'), 0.9), { drop: false });
    await page.keyboard.press('Escape');
    await expect(page.locator('.p-drop, #drag-ghost')).toHaveCount(0);
    await page.mouse.up();
    await expect(page.locator('.p-main')).toHaveCount(1);
    await expect(titles(page, 0)).toHaveText(['c', 'a', 'b']);
    await expect(title(page, 0)).toHaveText('c');
    // The next click works again.
    await tab('b').click();
    await expect(title(page, 0)).toHaveText('b');
  });

  test('a sidebar file and files from outside open where they are dropped', async ({ app, page }) => {
    await app.write('/ws/one.md', 'one');
    await app.write('/ws/two.md', 'two');
    await app.open('/docs/a.md', 'alpha');
    await page.evaluate(() => window.docdazi.workbench.openFolder('/ws'));
    await drag(page, page.locator('.tree-row', { hasText: 'one' }), await at(page.locator('.p-views'), 0.1));
    await expect(title(page, 0)).toHaveText('one');
    await expect(title(page, 1)).toHaveText('a');
    await expect(page.locator('.tab')).toHaveCount(2);

    const point = await at(pane(page, 1).locator('.p-views'), 0.5);
    await page.evaluate((p) => window.docdazi.platform.dragOver(p), point);
    await expect(pane(page, 1).locator('.p-drop')).toHaveText('Open here in a tab');
    await page.evaluate((p) => window.docdazi.platform.drop(['/ws/two.md', '/ws/one.md'], p), point);
    await expect(titles(page, 0)).toHaveText(['a', 'two', 'one']);
    await expect(page.locator('.p-main')).toHaveCount(1);
    await expect(page.locator('.p-drop')).toHaveCount(0);
  });
});

test.describe('1.1 1.4 windows', () => {
  test('a tab that goes to another window and back keeps its undo history and place', async ({ app, page }) => {
    await openAll(app, page, { '/docs/a.md': 'alpha', '/docs/long.md': parts('Part') });
    await page.keyboard.press(`${mod}+3`);
    await page.locator('.cm-content').click();
    await page.keyboard.press(`${mod}+Home`);
    await page.keyboard.type('typed ');
    await page.keyboard.press(`${mod}+1`);
    await page.locator('.p-reader').evaluate((node) => { node.scrollTop = 3000; });
    await page.waitForTimeout(100);
    await page.evaluate(async () => {
      const { createMemoryPlatform } = await import('/src/platform/memory.js');
      const { Workbench } = await import('/src/lib/workbench.svelte.js');
      const { workbench, platform } = window.docdazi;
      window.other = new Workbench(createMemoryPlatform({ peer: platform, windowLabel: 'doc-other' }));
      await window.other.init();
      await workbench.moveToWindow(workbench.tab, { toLabel: 'doc-other' });
    });
    await expect(title(page, 0)).toHaveText('a');
    expect(await page.evaluate(() => window.other.tab.doc.text.slice(0, 6))).toBe('typed ');
    await page.evaluate(() => window.other.moveToWindow(window.other.tab, { toLabel: 'doc-memory' }));
    await expect(title(page, 0)).toHaveText('long');
    expect(await page.locator('.p-reader').evaluate((node) => node.scrollTop)).toBe(3000);
    await page.keyboard.press(`${mod}+3`);
    await page.locator('.cm-content').focus();
    await page.keyboard.press(`${mod}+z`);
    expect((await app.editorText()).slice(0, 7)).toBe('## Part');
  });

  test('a tab dropped on another window goes there', async ({ app, page }) => {
    await openAll(app, page, { '/docs/a.md': 'alpha', '/docs/b.md': 'beta' });
    await page.evaluate(async () => {
      const { createMemoryPlatform } = await import('/src/platform/memory.js');
      const { Workbench } = await import('/src/lib/workbench.svelte.js');
      const { platform } = window.docdazi;
      window.other = new Workbench(createMemoryPlatform({ peer: platform, windowLabel: 'doc-other' }));
      await window.other.init();
      platform.state.underPointer = { windowLabel: 'doc-other', x: 300, y: 300 };
    });
    await drag(page, page.locator('.tab', { hasText: 'b' }), { x: -200, y: 300 });
    await expect.poll(() => page.evaluate(() => window.other.tab.doc.path)).toBe('/docs/b.md');
    await expect(title(page, 0)).toHaveText('a');
  });

  test('the tab menu moves tabs; the pin keeps the window on top', async ({ app, page }) => {
    await openAll(app, page, { '/docs/a.md': 'alpha', '/docs/b.md': 'beta' });
    await page.locator('.tab', { hasText: 'a' }).click({ button: 'right' });
    const item = (name) => page.locator('#context-menu button', { hasText: name });
    await expect(item('Move to New Window')).toBeEnabled();
    await item('Move to Right Pane').click();
    await expect(page.locator('#context-menu')).toBeHidden();
    await expect(title(page, 1)).toHaveText('a');
    await pane(page, 1).locator('.tab').click({ button: 'right' });
    await expect(item('Move to Right Pane')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.locator('#context-menu')).toBeHidden();

    const pin = page.locator('.p-pin-button:visible');
    await expect(pin).toHaveCount(1);
    await pin.click();
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => window.docdazi.platform.state.floating)).toBe(true);
    await pin.click();
    expect(await page.evaluate(() => window.docdazi.platform.state.floating)).toBe(false);
  });
});
