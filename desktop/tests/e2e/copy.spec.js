import { test, expect, mod } from './fixtures.js';

test.beforeEach(async ({ app: { page } }) => {
  // The computer's own clipboard stays as it is.
  await page.evaluate(() => {
    window.copies = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { window.copies.push(text); } } });
  });
});

const copies = (page) => page.evaluate(() => window.copies);

test('the button, Ctrl+Shift+C and the menus copy the whole source', async ({ app, page }) => {
  await app.open('/docs/a.md', '# A\n\n**bold**\n');
  const button = page.locator('.p-copy-button');
  await button.click();
  await expect(button).toHaveClass(/active/);
  await expect(button).toHaveAttribute('aria-label', 'Copied');
  await expect(button).toHaveAttribute('aria-label', 'Copy All Text');
  await page.keyboard.press(`${mod}+3`);
  await page.locator('.p-editor .cm-content').click();
  await page.keyboard.press(`${mod}+End`);
  await page.keyboard.type('more');
  await page.keyboard.press(`${mod}+Shift+c`);
  await expect.poll(() => copies(page)).toEqual(['# A\n\n**bold**\n', '# A\n\n**bold**\nmore']);

  await app.write('/docs/b.md', 'beta');
  await page.evaluate(() => window.docdazi.workbench.toggleFavorite('/docs/b.md'));
  await page.locator('#favorites .recent-row').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy All Text' }).click();
  await page.locator('.tab.active').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy All Text' }).click();
  await expect.poll(() => copies(page)).toEqual(['# A\n\n**bold**\n', '# A\n\n**bold**\nmore', 'beta', '# A\n\n**bold**\nmore']);
});

test('a control names itself on hover, and the next one at once', async ({ app, page }) => {
  await app.open('/docs/a.md', 'a');
  const tip = page.locator('#hover-tip');
  const find = page.locator('.p-find-button'), copy = page.locator('.p-copy-button'), settings = page.locator('.p-settings-button');
  await page.clock.install();
  await find.hover();
  await page.clock.runFor(300);
  await expect(tip).toBeHidden();
  await page.clock.runFor(150);
  await expect(tip).toHaveText('Find · Ctrl+F');
  await expect(tip).toBeVisible();
  await copy.hover();
  await expect(tip).toHaveText('Copy All Text · Ctrl+Shift+C');
  await expect(tip).toBeVisible();
  const at = await copy.boundingBox(), box = await tip.boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(at.y + at.height);
  // At the edge of the window it stays inside.
  await settings.hover();
  await expect(tip).toContainText('Preferences');
  const edge = await tip.boundingBox();
  expect(edge.x + edge.width).toBeLessThanOrEqual(1280);
  // A click hides it, and it stays away until the pointer comes back.
  await copy.hover();
  await copy.click();
  await page.clock.runFor(1000);
  await expect(tip).toBeHidden();
  await page.locator('.p-doc').hover();
  await copy.hover();
  await page.clock.runFor(450);
  await expect(tip).toBeVisible();
  await page.locator('.p-doc').hover();
  await expect(tip).toBeHidden();
});
