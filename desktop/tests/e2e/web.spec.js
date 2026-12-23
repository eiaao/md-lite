import { test, expect, mod } from './fixtures.js';

const page1 = '# Web notes\n\nSee [next](more/next.md) and ![pic](pic.png).\n\n```sh\nrm -rf /\n```\n\n- [ ] task\n';
const title = (page) => page.locator('.p-doc-title');
const publish = (page, pages) => page.evaluate((list) => { for (const [url, text] of Object.entries(list)) window.docdazi.platform.state.pages.set(url, text); }, pages);
const calls = (page, cmd) => page.evaluate((name) => window.docdazi.platform.state.calls.filter((call) => call.cmd === name).map((call) => call.args), cmd);

async function openLink(page, address) {
  await page.keyboard.press(`${mod}+l`);
  await page.locator('#link-address').fill(address);
  await page.keyboard.press('Enter');
}

test('3.8 a link opens as a read-only document: nothing to run, nothing to type in', async ({ page, app }) => {
  await publish(page, { 'https://x.test/docs/notes.md': page1, 'https://x.test/docs/more/next.md': '# Next\n' });
  await openLink(page, 'nonsense here');
  await expect(page.locator('#link-dialog .wrong')).toBeVisible();
  await page.keyboard.press('Escape');
  await openLink(page, 'x.test/docs/notes.md');
  await expect(page.locator('.p-doc h1')).toHaveText('Web notes');
  await expect(title(page)).toHaveText('notes');
  await expect(page.locator('.p-source')).toContainText('x.test');
  await expect(page.locator('.p-banner')).toBeVisible();
  await expect(page.locator('.codeblock .run')).toHaveCount(0);
  await expect(page.locator('.p-modes [data-mode=edit]')).toBeHidden();
  // Neither a task, nor a shortcut, nor typing changes it.
  await page.locator('input.task').click();
  await page.keyboard.press(`${mod}+b`);
  await page.keyboard.press(`${mod}+e`);
  await expect(page.locator('.p-views')).toHaveAttribute('data-mode', 'source');
  await page.locator('.cm-content').click();
  await page.keyboard.type('typed');
  expect(await app.docText()).toBe(page1);
  expect((await app.tabs()).at(-1).dirty).toBe(false);
  await page.keyboard.press(`${mod}+1`);
  // A link in it is relative to it, and Markdown stays here.
  await page.locator('.p-doc a', { hasText: 'next' }).click();
  await expect(title(page)).toHaveText('next');
  await expect(page.locator('.p-doc h1')).toHaveText('Next');
});

test('3.8 a page that cannot be read can be tried again; a pasted link opens', async ({ page, app: _ }) => {
  await openLink(page, 'https://github.com/a/b');
  await expect(page.locator('.p-web')).toContainText('The server answered 404.');
  await publish(page, { 'https://raw.githubusercontent.com/a/b/HEAD/README.md': '# Read me' });
  await page.locator('.p-retry').click();
  await expect(page.locator('.p-doc h1')).toHaveText('Read me');
  await expect(page.locator('.p-web')).toHaveCount(0);
  await publish(page, { 'https://x.test/a.md': '# Pasted' });
  await page.keyboard.press(`${mod}+Shift+v`);
  await page.locator('#paste-text').fill('https://x.test/a.md\n');
  await page.locator('#paste-read').click();
  await expect(page.locator('.p-doc h1')).toHaveText('Pasted');
});

test('3.9 code runs only after all of it was shown, and its output is under the document', async ({ page, app }) => {
  const code = Array.from({ length: 60 }, (_, i) => `echo ${i}`).join('\n');
  await app.open('/ws/a.md', `# A\n\n\`\`\`bash\n${code}\n\`\`\`\n\n\`\`\`python\nprint(1)\n\`\`\`\n`);
  await expect(page.locator('.codeblock .run')).toHaveCount(1);
  await page.locator('.codeblock .run').click();
  const dialog = page.locator('#run-dialog');
  await expect(dialog.locator('pre')).toHaveText(code);
  await expect(dialog).toContainText('/ws');
  await expect(dialog.getByText('Cancel')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  expect(await calls(page, 'run_script')).toHaveLength(0);

  await page.locator('.codeblock .run').click();
  await page.locator('#run-confirm').click();
  await expect(page.locator('.p-run')).toContainText('bash · a');
  const [{ id }] = await calls(page, 'run_script');
  const emit = (event, payload) => page.evaluate(([name, data]) => window.docdazi.platform.emit(name, data), [event, payload]);
  await emit('run-output', { id, text: Array.from({ length: 80 }, (_, i) => `line ${i}\n`).join('') });
  const output = page.locator('.p-run pre');
  await expect.poll(() => output.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThan(2);
  await emit('run-ended', { id, status: 0 });
  await expect(page.locator('.run-ending')).toHaveText('finished');
  await page.locator('.run-close').click();
  await expect(page.locator('.p-run')).toHaveCount(0);
});

test('3.9 a script file has a button and a shortcut; the terminal opens in its folder', async ({ page, app }) => {
  await app.write('/ws/go.sh', 'echo hi\n');
  await page.evaluate(() => window.docdazi.workbench.openPath('/ws/go.sh'));
  await expect(page.locator('.p-run-button')).toBeVisible();
  await page.keyboard.press('Control+Alt+r');
  await page.locator('#run-confirm').click();
  await page.locator('.run-stop').click();
  await expect(page.locator('.run-ending')).toHaveText('stopped');
  await page.keyboard.press('Control+Alt+o');
  await expect.poll(() => calls(page, 'open_terminal')).toEqual([{ folder: '/ws', terminal: '' }]);
  await page.keyboard.press(`${mod}+,`);
  await page.locator('#terminal-setting').selectOption('cmd');
  await expect.poll(() => page.evaluate(() => window.docdazi.workbench.prefs.values.terminal)).toBe('cmd');
});

test('3.10 slides start where one was reading, fit the screen, and end with Escape', async ({ page, app }) => {
  const long = Array.from({ length: 20 }, (_, i) => `- point ${i}`).join('\n');
  await app.open('/ws/deck.md', `# One\n\n${'text\n\n'.repeat(40)}\n---\n\n# Two\n\n${long}\n\n---\n\n# Three $x^2$\n`);
  await page.evaluate(() => window.docdazi.view.goTo({ line: 86, exact: true }));
  await page.locator('.p-present-button').click();
  const show = page.locator('#presentation');
  await expect(page.locator('#slide-count')).toHaveText('2 / 3');
  expect(await page.evaluate(() => window.docdazi.platform.state.fullscreen)).toBe(true);
  expect(await show.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0);
  await page.keyboard.press('ArrowRight');
  await expect(show.locator('h1 .math svg')).toBeVisible();
  const size = await show.locator('article').evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
  expect(size).toBeGreaterThan(28);
  await page.keyboard.press('Shift+Space');
  await expect(page.locator('#slide-count')).toHaveText('2 / 3');
  await show.click({ position: { x: 30, y: 30 } });
  await expect(page.locator('#slide-count')).toHaveText('3 / 3');
  await page.keyboard.press('Home');
  await expect(show.locator('h1')).toHaveText('One');
  await page.keyboard.press('Escape');
  await expect(show).toHaveCount(0);
  expect(await page.evaluate(() => window.docdazi.platform.state.fullscreen)).toBe(false);
  await page.keyboard.press('Control+Alt+Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('Space');
  await expect(show).toHaveCount(0);
});

test('3.11 formulas are typeset offline, in the text\'s colour and size', async ({ page, app }) => {
  const asked = [];
  page.on('request', (request) => { if (!request.url().startsWith('http://localhost') && !request.url().startsWith('data:')) asked.push(request.url()); });
  await app.open('/ws/m.md', 'Energy $E=mc^2$, 5 people paid $5 and $10.\n\n$$\n\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix} \\text{质量}\n$$\n\n```math\n\\ce{H2O} + \\cancel{x}\n```\n\n$$\\frac{1$$\n\n$\\href{javascript:alert(1)}{x}$\n');
  await expect(page.locator('.math svg').first()).toBeVisible();
  await expect(page.locator('.math-block > svg')).toHaveCount(2);
  await expect(page.locator('.math-block.failed')).toContainText('This formula could not be read.');
  await expect(page.locator('.p-doc')).toContainText('paid $5 and $10.');
  expect(await page.locator('.math a').evaluateAll((links) => links.flatMap((link) => link.getAttributeNames().map((name) => link.getAttribute(name))).filter((value) => value.includes('javascript')))).toEqual([]);
  const width = () => page.locator('.math svg').first().evaluate((node) => node.getBoundingClientRect().width);
  const before = await width();
  await page.keyboard.press(`${mod}+=`);
  await page.keyboard.press(`${mod}+=`);
  await expect.poll(width).toBeGreaterThan(before * 1.05);
  expect(asked).toEqual([]);
});

const report = '# Report\n\n$x^2$ and ![pic](img/a.png)\n\n```js\nconst a = 1;\n```\n\n```mermaid\nflowchart TD\nA --> B\n```\n\n- [x] done\n\n[[Note]] <img src="https://x.test/r.png">\n';

test('3.12 HTML export is one page without scripts that keeps its references', async ({ page, app }) => {
  const asked = [];
  page.on('request', (request) => { if (request.url().includes('x.test')) asked.push(request.url()); });
  await app.open('/ws/report.md', report);
  page.once('dialog', (dialog) => dialog.accept('/ws/report.html'));
  await page.evaluate(() => window.docdazi.workbench.export({ tab: window.docdazi.workbench.tab }, 'html'));
  const html = await app.file('/ws/report.html');
  expect(html).toContain('<title>report</title>');
  expect(html).not.toMatch(/<script|<button|data-line|class="copy/);
  await page.evaluate((text) => { const frame = Object.assign(document.createElement('div'), { id: 'out' }); frame.append(new DOMParser().parseFromString(text, 'text/html').querySelector('article')); window.out = frame; }, html);
  expect(await page.evaluate(() => [...window.out.querySelectorAll('img')].map((image) => image.getAttribute('src')))).toEqual(['img/a.png', 'https://x.test/r.png']);
  expect(await page.evaluate(() => ['.math svg', '.diagram svg', '.hljs-keyword', 'input[checked][disabled]'].map((name) => window.out.querySelectorAll(name).length))).toEqual([1, 1, 1, 1]);
  expect(await page.evaluate(() => window.out.textContent)).toContain('Note');
  // The page asks for no remote image while it is being written.
  expect(asked.filter((url) => url.includes('r.png')).length).toBeLessThanOrEqual(1);
});

test('3.12 what goes on paper is the document alone, light, with everything drawn', async ({ page, app }) => {
  await page.evaluate(() => window.docdazi.workbench.prefs.update({ theme: 'dark' }));
  await app.open('/ws/report.md', report);
  page.once('dialog', (dialog) => dialog.accept('/ws/report.pdf'));
  // While the PDF is written the page is what print media shows.
  await page.evaluate(() => { window.docdazi.platform.hold('print_pdf'); window.done = window.docdazi.workbench.export({ path: '/ws/report.md' }, 'pdf'); });
  await expect(page.locator('.p-doc .diagram svg')).toHaveCount(1);
  await expect(page.locator('#print .diagram svg')).toHaveCount(1);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#print h1')).toBeVisible();
  await expect(page.locator('#app')).toBeHidden();
  // An arrowhead taken from the page behind, which is hidden, would not be drawn.
  expect(await page.locator('#print .diagram').evaluate((node) => {
    const [, id] = /url\([^#]*#(.+?)["']?\)/.exec(node.querySelector('[marker-end]').getAttribute('marker-end'));
    return node.contains(document.getElementById(id));
  })).toBe(true);
  expect(await page.locator('#print').evaluate((node) => getComputedStyle(node).color)).toBe('rgb(31, 35, 40)');
  // The remote picture was not allowed on screen either.
  await expect(page.locator('#print .image-chip')).toHaveCount(1);
  const pdf = await page.pdf();
  expect(pdf.length).toBeGreaterThan(5000);
  await page.emulateMedia({ media: null });
  await page.evaluate(() => { window.docdazi.platform.resume('print_pdf'); return window.done; });
  await expect(page.locator('#print')).toHaveCount(0);
  await expect(page.locator('#toast')).toContainText('report.pdf');
  // Ctrl+P: the same page, to the print dialog.
  await page.evaluate(() => { window.print = () => { window.printed = document.querySelector('#print h1')?.textContent; window.dispatchEvent(new Event('afterprint')); }; });
  await page.keyboard.press(`${mod}+p`);
  await expect.poll(() => page.evaluate(() => window.printed)).toBe('Report');
  await expect(page.locator('#print')).toHaveCount(0);
});

test('3.14 the changelog opens as a document, once', async ({ page, app: _ }) => {
  await page.keyboard.press(`${mod}+,`);
  await page.locator('#open-changelog').click();
  await expect(title(page)).toHaveText('What’s New');
  await expect(page.locator('.p-doc h1')).toHaveText('Changelog');
  const count = await page.locator('.tab').count();
  await page.keyboard.press(`${mod}+,`);
  await page.locator('#open-changelog').click();
  await expect(page.locator('.tab')).toHaveCount(count);
});
