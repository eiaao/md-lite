import { test, expect, mod } from './fixtures.js';

/** Answers the next browser dialogs (the in-memory platform's stand-ins for native ones) in order. */
function answer(page, ...replies) {
  const seen = [];
  page.on('dialog', async (dialog) => {
    seen.push(dialog.message());
    const reply = replies.shift();
    if (reply === false || reply === undefined) await dialog.dismiss();
    else await dialog.accept(reply === true ? undefined : reply);
  });
  return seen;
}

test.describe('G5 files', () => {
  test('G5 Ctrl+O opens, Ctrl+N makes a note, Ctrl+S on a note asks where to save', async ({ app, page }) => {
    await app.write('/docs/a.md', '# A\n');
    answer(page, '/docs/a.md', 'kept.md');
    await page.keyboard.press(`${mod}+o`);
    await expect(page.locator('.p-doc-title')).toHaveText('a');
    await page.keyboard.press(`${mod}+n`);
    await expect(page.locator('.p-doc-title')).toHaveText('New note');
    await expect(page.locator('.p-views')).toHaveAttribute('data-mode', 'edit');
    await page.keyboard.type('more');
    await expect(page.locator('.p-save-state')).toHaveText('Unsaved · Ctrl+S');
    await page.keyboard.press(`${mod}+s`);
    await expect(page.locator('.p-doc-title')).toHaveText('kept');
    expect(await app.file('/memory/kept.md')).toBe('# New note\n\nmore');
    await expect(page.locator('.p-dirty-dot')).toBeHidden();
  });

  test('G5 Save As, autosave and reload after confirming', async ({ app, page }) => {
    await app.open('/docs/a.md', 'alpha');
    await page.keyboard.press(`${mod}+3`);
    await page.locator('.cm-content').click();
    await page.keyboard.press(`${mod}+End`);
    await page.keyboard.type(' beta');
    await expect(page.locator('.p-save-state')).toHaveText('Saving…');
    await expect.poll(() => app.file('/docs/a.md')).toBe('alpha beta');
    await expect(page.locator('.p-save-state')).toHaveText('✓ Saved');

    answer(page, true, 'copy.md');
    await page.keyboard.type(' gamma');
    await page.keyboard.press(`${mod}+r`);
    await expect.poll(() => app.docText()).toBe('alpha beta');

    await page.keyboard.press(`${mod}+Shift+s`);
    await expect(page.locator('.p-doc-title')).toHaveText('copy');
    expect(await app.file('/memory/copy.md')).toBe('alpha beta');
  });

  test('G5 a change on disk shows up; with edits it becomes a conflict to resolve', async ({ app, page }) => {
    await app.open('/docs/a.md', 'alpha');
    await page.evaluate(() => window.mdlite.platform.externalWrite('/docs/a.md', 'outside'));
    await expect.poll(() => app.docText()).toBe('outside');
    await expect(page.locator('.p-doc')).toHaveText('outside');

    await page.keyboard.press(`${mod}+3`);
    await page.locator('.cm-content').click();
    await page.keyboard.type('mine ');
    await page.evaluate(() => window.mdlite.platform.externalWrite('/docs/a.md', 'theirs'));
    await expect(page.locator('.p-conflict')).toBeVisible();
    expect(await app.file('/docs/a.md')).toBe('theirs');
    await page.locator('.p-conflict button', { hasText: 'Keep mine' }).click();
    await expect(page.locator('.p-conflict')).toBeHidden();
    expect(await app.file('/docs/a.md')).toBe(await app.docText());
  });

  test('G5 dropped files open; a dropped folder path becomes the working folder', async ({ app, page }) => {
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File(['# Dropped\n'], 'dropped.md', { type: 'text/markdown' }));
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    });
    await expect(page.locator('.p-doc-title')).toHaveText('dropped');
    await app.write('/ws/one.md', '# One');
    await page.evaluate(() => window.mdlite.platform.drop(['/ws']));
    await expect(page.locator('#workspace-name')).toHaveText('ws');
  });

  test('#22 a local Markdown link opens the linked file', async ({ app, page }) => {
    await app.write('/docs/sub/next.md', '# Next\n');
    await app.open('/docs/a.md', '[next chapter](sub/next.md)\n');
    await page.locator('.p-doc a', { hasText: 'next chapter' }).click();
    await expect(page.locator('.p-doc-title')).toHaveText('next');
  });

  test('#23 after Save As into another folder, relative images come from the new folder', async ({ app, page }) => {
    await page.evaluate(() => {
      window.mdlite.platform.writeFile('/x/pic.png', '', { data: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' });
      window.mdlite.platform.writeFile('/y/pic.png', '', { data: 'data:image/png;base64,iVBORw0KGgo=' });
    });
    await app.open('/x/doc.md', '![p](pic.png)\n');
    await expect(page.locator('.p-doc img[alt="p"]')).toHaveAttribute('src', /^data:image\/gif/);
    answer(page, '/y/doc.md');
    await page.keyboard.press(`${mod}+Shift+s`);
    await expect(page.locator('.p-doc-title')).toHaveText('doc');
    await expect(page.locator('.p-doc img[alt="p"]')).toHaveAttribute('src', /^data:image\/png/);
  });
});

test('G6 Ctrl+Shift+V pastes Markdown into a reading tab', async ({ app, page }) => {
  await page.keyboard.press(`${mod}+Shift+v`);
  await expect(page.locator('#paste')).toBeVisible();
  await page.locator('#paste-text').fill('# Pasted heading\n\nbody');
  await page.locator('#paste-read').click();
  await expect(page.locator('.p-doc-title')).toHaveText('Pasted Text');
  await expect(page.locator('.p-doc h1')).toHaveText('Pasted heading');
  await expect(page.locator('.p-views')).toHaveAttribute('data-mode', 'read');
});

test.describe('G7 sidebar', () => {
  test('G7 sidebar toggle, working folder tree, Ctrl+click and recent files', async ({ app, page }) => {
    await page.keyboard.press(`${mod}+\\`);
    await expect(page.locator('#app')).toHaveClass(/no-sidebar/);
    await page.keyboard.press(`${mod}+\\`);
    await expect(page.locator('#app')).not.toHaveClass(/no-sidebar/);

    await app.write('/ws/one.md', '# One');
    await app.write('/ws/sub/two.md', '# Two');
    answer(page, '/ws');
    await page.keyboard.press(`${mod}+Shift+o`);
    const tree = page.locator('#workspace-tree');
    await expect(tree.locator('.tree-row')).toHaveText(['sub', 'two', 'one']);
    await tree.locator('.tree-row.folder').click();
    await expect(tree.locator('.tree-row')).toHaveText(['sub', 'one']);
    await app.write('/ws/three.md', '# Three');
    await page.locator('#workspace-refresh').click();
    await expect(tree.locator('.tree-row')).toHaveText(['sub', 'one', 'three']);
    await tree.locator('.tree-row', { hasText: 'one' }).click();
    await expect(page.locator('.p-doc-title')).toHaveText('one');
    await expect(tree.locator('.tree-row.active')).toHaveText('one');
    await tree.locator('.tree-row', { hasText: 'three' }).click({ modifiers: ['ControlOrMeta'] });
    await expect(page.locator('.p-tabs .tab')).toHaveCount(2);
    await page.locator('#recent-block .disclosure').click();
    await expect(page.locator('#recent .recent-row .name')).toHaveText(['three.md', 'one.md']);
    await page.locator('#recent .recent-row', { hasText: 'one.md' }).click();
    await expect(page.locator('.p-doc-title')).toHaveText('one');
    await page.locator('#workspace-close').click();
    await expect(page.locator('#open-folder')).toBeVisible();
  });

  test('G7 outline filter, collapse, jump, follow and Ctrl+Alt+arrows', async ({ app, page }) => {
    const text = Array.from({ length: 12 }, (_, i) => `# Part ${i + 1}\n\n## Detail ${i + 1}\n\n${'Words to read. '.repeat(80)}\n`).join('\n');
    await app.open('/docs/outline.md', text);
    const outline = page.locator('.p-outline');
    await expect(outline.locator('.outline-row')).toHaveCount(24);
    await page.locator('.p-outline-filter').fill('Detail 1');
    await expect(outline.locator('.outline-row')).toHaveText(['Detail 1', 'Detail 10', 'Detail 11', 'Detail 12']);
    await page.locator('.p-outline-filter').fill('');
    await page.locator('.p-collapse-all').click();
    await expect(outline.locator('.outline-row')).toHaveCount(12);
    await page.locator('.p-collapse-all').click();
    await expect(outline.locator('.outline-row')).toHaveCount(24);
    await outline.locator('.outline-row', { hasText: 'Part 6' }).click();
    await expect(outline.locator('.outline-row.active')).toHaveText('Part 6');
    await expect.poll(() => page.locator('.p-reader').evaluate((node) => node.scrollTop)).toBeGreaterThan(1000);
    await page.locator('.p-reader').focus();
    await page.keyboard.press(`${mod}+Alt+ArrowDown`);
    await expect(outline.locator('.outline-row.active')).toHaveText('Detail 6');
    await page.keyboard.press(`${mod}+Alt+ArrowUp`);
    await expect(outline.locator('.outline-row.active')).toHaveText('Part 6');
    await page.locator('.p-reader').evaluate((node) => { node.scrollTop = 0; });
    await expect(outline.locator('.outline-row.active')).toHaveText('Part 1');
  });
});

test.describe('G8 find', () => {
  test('G8 the reading find bar and the editor search panel', async ({ app, page }) => {
    await app.open('/docs/find.md', '# Find\n\nneedle one\n\nneedle two\n\nneedle three\n');
    await page.keyboard.press(`${mod}+f`);
    await expect(page.locator('.p-findbar')).toBeVisible();
    await expect(page.locator('.p-find-input')).toBeFocused();
    await page.keyboard.type('needle');
    // Which of the three paragraphs holds the reading selection.
    const hit = () => page.evaluate(() => [...(CSS.highlights.get('find') ?? [])][0]?.startContainer.parentElement.closest('p')?.textContent ?? null);
    await page.keyboard.press('Enter');
    await expect.poll(hit).toBe('needle one');
    await page.keyboard.press('Enter');
    await expect.poll(hit).toBe('needle two');
    await page.keyboard.press('Shift+Enter');
    await expect.poll(hit).toBe('needle one');
    await page.keyboard.press('F3');
    await expect.poll(hit).toBe('needle two');
    await page.keyboard.press('Shift+F3');
    await expect.poll(hit).toBe('needle one');
    await page.keyboard.press(`${mod}+g`);
    await expect.poll(hit).toBe('needle two');
    await expect(page.locator('.p-find-status')).toHaveText('');
    await page.locator('.p-find-input').press('Escape');
    await expect(page.locator('.p-findbar')).toBeHidden();
    expect(await page.evaluate(() => CSS.highlights.has('find'))).toBe(false);

    await page.keyboard.press(`${mod}+2`);
    await page.locator('.cm-content').click();
    await page.evaluate(() => window.mdlite.view.editor.view.dispatch({ selection: { anchor: 0 } }));
    await page.keyboard.press(`${mod}+f`);
    await expect(page.locator('.cm-search')).toBeVisible();
    await expect(page.locator('.p-findbar')).toBeHidden();
    const field = page.locator('.cm-search input[name="search"]');
    await field.pressSequentially('needle');
    // Match starts: one at 8, two at 20, three at 32.
    const caret = () => page.evaluate(() => window.mdlite.view.editor.view.state.selection.main.from);
    await field.press('Enter');
    await expect.poll(caret).toBe(8);
    await field.press('Enter');
    await expect.poll(caret).toBe(20);
    await field.press('Shift+Enter');
    await expect.poll(caret).toBe(8);
    await page.keyboard.press('F3');
    await expect.poll(caret).toBe(20);
    await page.keyboard.press('F3');
    await expect.poll(caret).toBe(32);
    await page.keyboard.press('Shift+F3');
    await expect.poll(caret).toBe(20);
    await page.keyboard.press(`${mod}+g`);
    await expect.poll(caret).toBe(32);
    await field.press('Escape');
    await expect(page.locator('.cm-search')).toBeHidden();

    // #25: Ctrl+W closes the editor's find panel first, not the document.
    await page.keyboard.press(`${mod}+f`);
    await expect(page.locator('.cm-search')).toBeVisible();
    await page.keyboard.press(`${mod}+w`);
    await expect(page.locator('.cm-search')).toBeHidden();
    await expect(page.locator('.p-doc-title')).toHaveText('find');
  });
});

test.describe('G9 settings', () => {
  test('G9 theme, width, language, accent, remote images, updates and text size', async ({ app, page }) => {
    await page.keyboard.press(`${mod}+,`);
    const settings = page.locator('#settings');
    await expect(settings).toBeVisible();
    await settings.locator('[data-setting="theme"] button[value="dark"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await settings.locator('[data-setting="width"] button[value="wide"]').click();
    expect(await page.evaluate(() => document.documentElement.style.getPropertyValue('--column'))).toBe('980px');
    await settings.locator('#accents [data-accent="pink"]').click();
    expect(await page.evaluate(() => document.documentElement.style.getPropertyValue('--accent'))).toBe('#e0457b');
    await settings.locator('#remote-setting').check();
    await settings.locator('#update-setting').check();
    await settings.locator('[data-setting="language"] button[value="es"]').click();
    await expect(page.locator('.p-modes [data-mode="read"] .label')).toHaveText('Lectura');
    await expect(page.locator('.p-doc h1')).toHaveText('Un espacio para tus ideas.');
    const prefs = await page.evaluate(() => window.mdlite.platform.invoke('get_prefs'));
    expect(prefs.values).toMatchObject({ theme: 'dark', width: 'wide', accent: 'pink', remote: true, updates: true, language: 'es' });
    await page.keyboard.press(`${mod}+w`);
    await expect(settings).toBeHidden();

    await page.keyboard.press(`${mod}+=`);
    await expect(page.locator('.p-zoom-reset')).toHaveText('18');
    await page.keyboard.press(`${mod}+-`);
    await page.keyboard.press(`${mod}+-`);
    await expect(page.locator('.p-zoom-reset')).toHaveText('16');
    await page.keyboard.press(`${mod}+0`);
    await expect(page.locator('.p-zoom-reset')).toHaveText('17');
    await page.keyboard.press(`${mod}+/`);
    await expect(page.locator('#shortcuts')).toBeVisible();
    await expect(page.locator('#shortcut-grid section')).toHaveCount(5);
  });

  test('G9 a preference change from another window arrives; an older one is ignored', async ({ app, page }) => {
    await page.evaluate(() => window.mdlite.platform.emit('prefs-changed', { rev: 50, values: { theme: 'dark' } }));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.evaluate(() => window.mdlite.platform.emit('prefs-changed', { rev: 49, values: { theme: 'light' } }));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });
});

test('G10 focus mode and the status bar', async ({ app, page }) => {
  await app.open('/docs/count.md', 'one two three four');
  await expect(page.locator('.p-stat-words')).toHaveText('4 words');
  await expect(page.locator('.p-stat-minutes')).toHaveText('1 min read');
  await expect(page.locator('.p-stat-progress')).toHaveText(/\d+%/);
  await expect(page.locator('.p-mode-label')).toHaveText('READING');
  await page.keyboard.press(`${mod}+Shift+f`);
  await expect(page.locator('#app')).toHaveClass(/focus/);
  await expect(page.locator('.p-status')).toBeHidden();
  await page.keyboard.press(`${mod}+Shift+f`);
  await expect(page.locator('.p-status')).toBeVisible();
});

test.describe('G11 window', () => {
  test('G9 with updates on, a start a day after the last check asks GitHub', async ({ app, page }) => {
    let url = null;
    await page.route('https://api.github.com/**', (route) => {
      url = route.request().url();
      route.fulfill({ json: { tag_name: 'v0.0.1', html_url: 'https://github.com/eiaao/md-lite/releases/tag/v0.0.1' } });
    });
    await page.addInitScript(() => { window.__MDLITE_MEMORY__ = { prefs: { updates: true, lastUpdateCheck: 0 } }; });
    await page.reload();
    await page.waitForFunction(() => window.mdlite?.workbench.ready);
    await expect.poll(() => url).toBe('https://api.github.com/repos/eiaao/md-lite/releases/latest');
  });

  test('G11 update check asks eiaao/md-lite', async ({ app, page }) => {
    let url = null;
    await page.route('https://api.github.com/**', (route) => {
      url = route.request().url();
      route.fulfill({ json: { tag_name: 'v9.9.9', html_url: 'https://github.com/eiaao/md-lite/releases/tag/v9.9.9' } });
    });
    const seen = answer(page, false);
    await page.keyboard.press(`${mod}+,`);
    await page.locator('#check-updates').click();
    await expect.poll(() => seen.length).toBe(1);
    expect(url).toBe('https://api.github.com/repos/eiaao/md-lite/releases/latest');
    expect(seen[0]).toContain('9.9.9');
  });

  test('G11 toast, window title and F5', async ({ app, page }) => {
    await page.evaluate(() => { window.stillHere = true; });
    await page.evaluate(() => window.mdlite.workbench.openPath('/docs/missing.md'));
    await expect(page.locator('#toast')).toContainText('Unable to open missing.md');
    await app.open('/docs/a.md', 'alpha');
    await expect(page).toHaveTitle('a — MD Lite');
    await page.keyboard.press(`${mod}+3`);
    await page.locator('.cm-content').click();
    await page.keyboard.type('x');
    await expect(page).toHaveTitle('• a — MD Lite');
    await page.keyboard.press('F5');
    await page.keyboard.press(`${mod}+Shift+r`);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.stillHere)).toBe(true);
  });

  test('G11 closing the window keeps drafts without asking', async ({ app, page }) => {
    const seen = answer(page);
    await page.locator('#new-button').click();
    await page.keyboard.type('Draft line');
    await page.evaluate(() => window.mdlite.workbench.prefs.update({ recentOpen: true }));
    const reply = await page.evaluate(() => window.mdlite.platform.requestClose());
    expect(reply.ok).toBe(true);
    expect(seen).toEqual([]);
    const files = await page.evaluate(() => window.mdlite.platform.files());
    const recovered = files.find((path) => path.startsWith('/memory/Recovered/New note '));
    expect(await app.file(recovered)).toBe('# New note\n\nDraft line');
    await expect(page.locator('#recent .recent-row').first()).toHaveAttribute('title', recovered);
  });

  test('G11 Ctrl+Q asks about drafts; cancel keeps the window working', async ({ app, page }) => {
    await page.locator('#new-button').click();
    await page.keyboard.type('Draft');
    const seen = answer(page, false, false);
    await page.keyboard.press(`${mod}+q`);
    await expect.poll(() => seen.length).toBe(2);
    await expect(page.locator('#freeze')).toBeHidden();
    expect(await page.evaluate(() => window.mdlite.platform.state.quit)).toBe(false);
    await page.locator('.cm-content').click();
    await page.keyboard.type('!');
    expect(await app.docText()).toContain('Draft!');
  });
});

test.describe('code review round 3', () => {
  test('#1 undo and redo do not change a document being reloaded', async ({ app, page }) => {
    await app.open('/docs/a.md', 'alpha');
    await page.keyboard.press(`${mod}+3`);
    await page.locator('.cm-content').click();
    await page.keyboard.press(`${mod}+End`);
    await page.keyboard.type(' typed');
    await page.evaluate(() => {
      window.mdlite.platform.hold('read_document');
      window.mdlite.workbench.reload(window.mdlite.workbench.tab, { ask: false });
    });
    await page.keyboard.press(`${mod}+z`);
    await page.locator('.p-formatbar [data-format="undo"]').click({ force: true });
    expect(await app.editorText()).toBe('alpha typed');
    await page.evaluate(() => window.mdlite.platform.resume('read_document'));
    await expect.poll(() => app.editorText()).toBe('alpha');
  });

  test('#20 an image reference with %-escapes is decoded once', async ({ app, page }) => {
    await page.evaluate(() => window.mdlite.platform.writeFile('/docs/photo#1.png', '', { data: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }));
    await app.open('/docs/pics.md', '![p](photo%231.png)\n');
    await expect(page.locator('.p-doc img[alt="p"]')).toHaveAttribute('src', /^data:image\/gif/);
  });

  test('#21 each tab keeps its editor scroll position', async ({ app, page }) => {
    await app.open('/docs/long.md', Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n'));
    await page.keyboard.press(`${mod}+3`);
    // Leaving reading mode scrolls the editor to the reading place one frame later; then move on.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate(() => {
      const { view } = window.mdlite.view.editor;
      view.dispatch({ selection: { anchor: view.state.doc.line(300).from }, scrollIntoView: true });
    });
    await expect.poll(() => page.evaluate(() => window.mdlite.workbench.tab.editorScroll)).toBeGreaterThan(1000);
    await app.open('/docs/short.md', 'short', { newTab: true });
    await page.keyboard.press(`${mod}+3`);
    await page.keyboard.press(`${mod}+PageUp`);
    await expect(page.locator('.p-doc-title')).toHaveText('long');
    await expect.poll(() => page.evaluate(() => window.mdlite.view.editor.view.scrollDOM.scrollTop)).toBeGreaterThan(1900);
  });

  test('#22 #23 reading find marks the right letters, and an unfound word clears the old mark', async ({ app, page }) => {
    await app.open('/docs/unicode.md', 'İABC and ABC\n');
    await page.keyboard.press(`${mod}+f`);
    await page.keyboard.type('abc');
    await page.keyboard.press('Enter');
    const marked = () => page.evaluate(() => [...(CSS.highlights.get('find') ?? [])][0]?.toString() ?? null);
    await expect.poll(marked).toBe('ABC');
    expect(await page.evaluate(() => [...CSS.highlights.get('find')][0].startOffset)).toBe(1);
    await page.locator('.p-find-input').fill('nothing here');
    await page.keyboard.press('Enter');
    await expect(page.locator('.p-find-status')).toHaveText('No results');
    expect(await page.evaluate(() => CSS.highlights.has('find'))).toBe(false);
  });
});

test.describe('code review round 4', () => {
  const sections = Array.from({ length: 60 }, (_, i) => `## Part ${i}\n\n${'text '.repeat(60)}`).join('\n\n');
  const frames = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  test('r4 #8 a drop while the window closes is refused like any other input', async ({ app, page }) => {
    await app.write('/docs/late.md', 'late');
    await app.open('/docs/a.md', 'alpha');
    const claims = await page.evaluate(async () => {
      const { platform, workbench } = window.mdlite;
      workbench.freeze();
      platform.drop(['/docs/late.md']);
      await new Promise((resolve) => setTimeout(resolve, 100));
      return platform.state.calls.filter((call) => call.cmd === 'claim_open' && call.args.path === '/docs/late.md').length;
    });
    expect(claims).toBe(0);
  });

  test('r4 #12 split scrolling started in one tab does not move the tab shown next', async ({ app, page }) => {
    await app.open('/docs/b.md', sections);
    await page.evaluate(() => { document.querySelector('.p-reader').scrollTop = 1500; });
    await expect.poll(() => page.evaluate(() => window.mdlite.workbench.tab.readerScroll)).toBe(1500);
    await app.open('/docs/a.md', sections, { newTab: true });
    await page.keyboard.press(`${mod}+4`);
    await frames(page);
    // The scroll event, its frame, and the change of tab in between.
    await page.evaluate(() => new Promise((resolve) => {
      const { view, workbench } = window.mdlite;
      const scroller = view.editor.view.scrollDOM;
      scroller.addEventListener('scroll', () => {
        workbench.select(workbench.tabs.find((tab) => tab.doc.path === '/docs/b.md'));
        queueMicrotask(resolve);
      }, { once: true });
      scroller.scrollTop = 600;
    }));
    await frames(page);
    await expect(page.locator('.p-doc-title')).toHaveText('b');
    expect(await page.evaluate(() => document.querySelector('.p-reader').scrollTop)).toBe(1500);
  });

  test('r4 #13 the line at the top of a scrolled editor is the one shown there', async ({ app, page }) => {
    await app.open('/docs/long.md', Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n'));
    await page.keyboard.press(`${mod}+3`);
    await frames(page);
    await page.evaluate(() => { window.mdlite.view.editor.view.scrollDOM.scrollTop = 3000; });
    await frames(page);
    const { said, shown } = await page.evaluate(() => {
      const { editor } = window.mdlite.view;
      const top = editor.view.scrollDOM.getBoundingClientRect().top + 8;
      const line = [...document.querySelectorAll('.cm-line')].find((item) => item.getBoundingClientRect().bottom > top);
      return { said: editor.topLine(), shown: Number(line.textContent.split(' ')[1]) };
    });
    expect(shown).toBeGreaterThan(50);
    expect(said).toBe(shown);
  });

  test('r4 #14 Ctrl+Alt+Down in the editor goes to the next heading', async ({ app, page }) => {
    await app.open('/docs/parts.md', '# One\n\ntext\n\n# Two\n\ntext\n\n# Three\n');
    await page.keyboard.press(`${mod}+3`);
    await frames(page);
    await page.locator('.cm-content').focus();
    await page.keyboard.press(`${mod}+Alt+ArrowDown`);
    const { ranges, line } = await page.evaluate(() => {
      const { state } = window.mdlite.view.editor.view;
      return { ranges: state.selection.ranges.length, line: state.doc.lineAt(state.selection.main.head).text };
    });
    expect(ranges).toBe(1);
    expect(line).toBe('# Two');
  });

  test('r4 #15 Ctrl+F again returns to the find box with the term selected', async ({ app, page }) => {
    await app.open('/docs/a.md', 'alpha beta');
    await page.keyboard.press(`${mod}+f`);
    await page.keyboard.type('alpha');
    await page.locator('.p-doc p').click();
    await expect(page.locator('.p-find-input')).not.toBeFocused();
    await page.keyboard.press(`${mod}+f`);
    await expect(page.locator('.p-find-input')).toBeFocused();
    await page.keyboard.type('beta');
    await expect(page.locator('.p-find-input')).toHaveValue('beta');
  });

  test('r4 #16 a new term and another tab each start from the first match', async ({ app, page }) => {
    const text = 'red blue red blue';
    await app.open('/docs/a.md', text);
    await page.keyboard.press(`${mod}+f`);
    const at = () => page.evaluate(() => [...(CSS.highlights.get('find') ?? [])][0]?.startOffset ?? null);
    await page.keyboard.type('red');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect.poll(at).toBe(9);
    await page.locator('.p-find-input').fill('blue');
    await page.keyboard.press('Enter');
    await expect.poll(at).toBe(4);
    await page.locator('.p-find-input').fill('missing');
    await page.keyboard.press('Enter');
    await page.locator('.p-find-input').fill('blue');
    await page.keyboard.press('Enter');
    await app.open('/docs/b.md', text, { newTab: true });
    await page.keyboard.press(`${mod}+f`);
    await expect(page.locator('.p-find-status')).toHaveText('');
    await page.keyboard.press('Enter');
    await expect.poll(at).toBe(4);
  });
});
