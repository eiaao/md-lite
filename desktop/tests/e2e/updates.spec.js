import { test, expect, mod } from './fixtures.js';

const release = (page, answer) => page.route('https://api.github.com/**', (route) => route.fulfill(answer ?? { json: { tag_name: 'v0.5.0', html_url: 'https://github.com/eiaao/md-lite/releases/tag/v0.5.0' } }));
const found = (page, installable) => page.evaluate((value) => { window.docdazi.platform.state.update = { version: '0.5.0', installable: value }; }, installable);
const dialog = (page) => page.locator('#update-dialog');
const calls = (page, cmd) => page.evaluate((name) => window.docdazi.platform.state.calls.filter((call) => call.cmd === name).map((call) => call.args), cmd);

async function ask(page) {
  await page.keyboard.press(`${mod}+,`);
  await page.locator('#check-updates').click();
}

test('3.15 a newer version is downloaded, waits in the status bar, and installs through the quit', async ({ page, app }) => {
  await release(page);
  await found(page, true);
  await page.evaluate(() => window.docdazi.platform.hold('download_update'));
  await ask(page);
  await expect(dialog(page)).toHaveAttribute('data-phase', 'downloading');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.docdazi.platform.resume('download_update'));
  await expect(page.locator('.p-update')).toHaveText('Update to 0.5.0');
  await app.open('/ws/a.md', 'text');
  await ask(page);
  await expect(dialog(page)).toHaveAttribute('data-phase', 'ready');
  await page.locator('#update-install').click();
  await expect.poll(() => page.evaluate(() => window.docdazi.platform.state.quit)).toBe('update');
});

test('3.15 a copy that cannot replace itself offers the download page; failures say why', async ({ page, app: _ }) => {
  await release(page, { status: 404, body: '' });
  await ask(page);
  await expect(dialog(page)).toContainText('Nothing has been released yet');
  await dialog(page).getByText('Close').click();
  await page.unroute('https://api.github.com/**');
  await release(page, { status: 503, body: '' });
  await ask(page);
  await expect(dialog(page)).toContainText('GitHub: 503');
  await page.unroute('https://api.github.com/**');
  await release(page);
  await found(page, false);
  await page.evaluate(() => { window.open = () => null; });
  await dialog(page).getByText('Try Again').click();
  await expect(dialog(page)).toHaveAttribute('data-phase', 'available');
  await page.locator('#update-download').click();
  await expect.poll(() => calls(page, 'open_external')).toEqual([{ url: 'https://github.com/eiaao/md-lite/releases/tag/v0.5.0' }]);
  expect(await calls(page, 'download_update')).toEqual([]);
  await page.unroute('https://api.github.com/**');
  await release(page, { json: { tag_name: 'v0.1.0', html_url: 'https://x.test' } });
  await ask(page);
  await expect(dialog(page)).toHaveAttribute('data-phase', 'current');
});
