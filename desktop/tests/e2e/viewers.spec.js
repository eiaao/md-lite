import { test, expect, mod } from './fixtures.js';

/** A PNG of one colour, made in the page. */
const png = (page, width, height) => page.evaluate(([w, h]) => {
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  canvas.getContext('2d').fillRect(0, 0, w, h);
  return canvas.toDataURL();
}, [width, height]);

const show = (page, path, data) => page.evaluate(async ([p, d]) => {
  if (d) window.docdazi.platform.writeFile(p, '', { data: d });
  await window.docdazi.workbench.openPath(p);
}, [path, data]);
const change = (page, path, data) => page.evaluate(([p, d]) => {
  window.docdazi.platform.writeFile(p, '', { data: d });
  window.docdazi.platform.emit('file-changed', { path: p, baseline: { hash: d.length + d.slice(-40) } });
}, [path, data]);
const calls = (page, cmd) => page.evaluate((name) => window.docdazi.platform.state.calls.filter((call) => call.cmd === name).map((call) => call.args), cmd);

/** A PDF of blank pages with a word and a web link on each. */
function pdf(pages) {
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${pages}/Kids[${Array.from({ length: pages }, (_, i) => `${4 + i * 3} 0 R`).join(' ')}]>>`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  for (let i = 0; i < pages; i++) {
    const text = `BT /F1 24 Tf 40 340 Td (Page ${i + 1}) Tj ET`;
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + i * 3} 0 R/Annots[${6 + i * 3} 0 R]>>`,
      `<</Length ${text.length}>>stream\n${text}\nendstream`, '<</Type/Annot/Subtype/Link/Rect[40 200 140 240]/Border[0 0 0]/A<</S/URI/URI(https://x.test/a)>>>>');
  }
  let file = '%PDF-1.4\n';
  const at = objects.map((object, i) => { const offset = file.length; file += `${i + 1} 0 obj${object}endobj\n`; return offset; });
  const xref = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return `data:application/pdf;base64,${Buffer.from(file, 'latin1').toString('base64')}`;
}

test('a picture fits the pane until it is zoomed, and is never written', async ({ page, app: _ }) => {
  await show(page, '/ws/wide.png', await png(page, 3000, 1000));
  const picture = page.locator('.picture img');
  const width = () => picture.evaluate((node) => node.getBoundingClientRect().width);
  const pane = await page.locator('.picture').evaluate((node) => node.clientWidth);
  await expect.poll(width).toBeCloseTo(pane - 32, 0);
  await expect(page.locator('.p-stat-viewed')).toContainText('3000 × 1000');
  for (const hidden of ['.p-modes', '.p-find-button', '.p-zoom-in', '.p-encoding']) await expect(page.locator(hidden)).toBeHidden();
  await page.keyboard.press(`${mod}+=`);
  await expect.poll(width).toBeCloseTo((pane - 32) * 1.25, 0);
  // It keeps that size and place while another tab is in front.
  await page.locator('.picture').evaluate((node) => { node.scrollLeft = 100; });
  await page.keyboard.press(`${mod}+t`);
  await expect(picture).toBeHidden();
  await page.keyboard.press(`${mod}+Shift+Tab`);
  await expect.poll(width).toBeCloseTo((pane - 32) * 1.25, 0);
  expect(await page.locator('.picture').evaluate((node) => node.scrollLeft)).toBe(100);
  await page.locator('.p-viewer-zoom button').nth(1).click();
  await expect.poll(width).toBeCloseTo(pane - 32, 0);
  await picture.dblclick();
  await expect.poll(width).toBe(3000);
  await picture.dblclick({ position: { x: 1500, y: 300 } });
  await expect.poll(width).toBeCloseTo(pane - 32, 0);
  for (const keys of ['3', 'e', 's', 'f', 'p']) await page.keyboard.press(`${mod}+${keys}`);
  await expect(page.locator('.p-findbar')).toBeHidden();
  await expect(page.locator('.p-views')).toHaveAttribute('data-mode', 'read');
  for (const cmd of ['write_document', 'save_as', 'git_lines']) expect(await calls(page, cmd)).toEqual([]);
  // Save As copies the file itself.
  page.once('dialog', (dialog) => dialog.accept('/ws/copy.png'));
  await page.keyboard.press(`${mod}+Shift+s`);
  await expect(page.locator('.p-doc-title')).toHaveText('copy');
  expect(await calls(page, 'copy_file')).toEqual([{ from: '/ws/wide.png', to: '/ws/copy.png' }]);
});

test('a broken picture says so and recovers when the file changes', async ({ page, app: _ }) => {
  await show(page, '/ws/small.png', 'data:image/png;base64,AAAA');
  await expect(page.locator('.viewer-failed')).toBeVisible();
  await page.locator('.viewer-failed button').click();
  expect(await calls(page, 'open_with_system')).toEqual([{ path: '/ws/small.png' }]);
  await change(page, '/ws/small.png', await png(page, 40, 20));
  await expect(page.locator('.viewer-failed')).toHaveCount(0);
  // Small pictures keep their size.
  await expect.poll(() => page.locator('.picture img').evaluate((node) => node.getBoundingClientRect().width)).toBe(40);
});

test('a PDF keeps its page when the file changes; its links go to the browser', async ({ page, app: _ }) => {
  await show(page, '/ws/paper.pdf', pdf(5));
  await expect(page.locator('.p-stat-viewed')).toContainText('5 pages');
  await expect(page.locator('.textLayer').first()).toContainText('Page 1');
  const width = () => page.locator('.pdf .page').first().evaluate((node) => node.getBoundingClientRect().width);
  const fitting = await width();
  expect(fitting).toBeGreaterThan(await page.locator('.pdf').evaluate((node) => node.clientWidth - 60));
  await page.keyboard.press(`${mod}+-`);
  await expect.poll(width).toBeLessThan(fitting * 0.85);
  await page.keyboard.press(`${mod}+0`);
  await expect.poll(async () => Math.abs(await width() - fitting)).toBeLessThan(2);
  await page.locator('.annotationLayer a').first().click();
  expect(await calls(page, 'open_external')).toEqual([{ url: 'https://x.test/a' }]);
  await page.locator('.pdf .page').nth(3).evaluate((node) => node.scrollIntoView());
  await expect.poll(() => page.evaluate(() => window.docdazi.workbench.tab.viewedPage)).toBe(4);
  await change(page, '/ws/paper.pdf', pdf(6));
  await expect(page.locator('.p-stat-viewed')).toContainText('6 pages');
  await expect(page.locator('.textLayer', { hasText: 'Page 4' })).toBeInViewport();
});

test('sound stops when its tab goes behind another', async ({ page, app: _ }) => {
  // A second of silence.
  const wav = Buffer.alloc(16044);
  wav.write('RIFF', 0); wav.writeUInt32LE(16036, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
  await show(page, '/ws/tone.wav', `data:audio/wav;base64,${wav.toString('base64')}`);
  const audio = page.locator('.p-viewer audio');
  await audio.evaluate((node) => { node.loop = true; return node.play(); });
  await page.keyboard.press(`${mod}+t`);
  await expect.poll(() => audio.evaluate((node) => node.paused)).toBe(true);
});

test('an SVG reads as the drawing and is edited as source; one that cannot be drawn is shown as written', async ({ page, app }) => {
  const svg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8">${inner}</svg>`;
  await app.write('/ws/shape.svg', svg('<script>document.title = "ran"</script><rect width="16" height="8"/>'));
  await show(page, '/ws/shape.svg');
  await expect.poll(() => page.locator('.drawing img').evaluate((node) => node.getBoundingClientRect().width)).toBe(256);
  await expect(page.locator('.p-stat-kind')).toHaveText('SVG');
  await page.keyboard.press(`${mod}+4`);
  await page.locator('.cm-content').click();
  await page.keyboard.press(`${mod}+a`);
  await page.keyboard.type('<svg broken');
  await expect(page.locator('.p-doc .codeblock code')).toHaveText('<svg broken');
  await expect(page.locator('.drawing')).toHaveCount(0);
});

test('the tree lists what opens, text search stays with text, and Office files go to their own application', async ({ page, app }) => {
  for (const name of ['a.png', 'b.pdf', 'notes.txt', 'c.docx', 'n.ipynb']) await app.write(`/ws/${name}`, name.endsWith('.docx') ? '\u0001' : 'needle');
  await page.evaluate(() => window.docdazi.workbench.openFolder('/ws'));
  await expect(page.locator('.tree-row')).toContainText(['a.png', 'b.pdf']);
  await page.keyboard.press(`${mod}+Alt+Shift+f`);
  await page.keyboard.type('needle');
  await expect.poll(async () => (await calls(page, 'search_files')).at(-1)?.files.map((path) => path.split('/').pop()).filter((name) => name !== 'c.docx')).toEqual(['n.ipynb', 'notes.txt']);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.docdazi.workbench.openPath('/ws/c.docx'));
  expect(await calls(page, 'open_with_system')).toEqual([{ path: '/ws/c.docx' }]);
});

test('the status bar shows the encoding, which a question can change', async ({ page, app }) => {
  await page.evaluate(() => window.docdazi.platform.writeFile('/ws/说明.txt', '你好', { encoding: 'gbk' }));
  await show(page, '/ws/说明.txt');
  await expect(page.locator('.p-encoding')).toHaveText('GBK');
  page.once('dialog', (dialog) => { expect(dialog.message()).toContain('GBK does not include'); return dialog.accept(); });
  await page.keyboard.press(`${mod}+3`);
  await page.locator('.cm-content').click();
  await page.keyboard.insertText('😀');
  await expect(page.locator('.p-encoding')).toHaveText('UTF-8');
  await expect.poll(() => app.file('/ws/说明.txt')).toContain('😀');
});
