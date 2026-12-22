import { test as base, expect } from '@playwright/test';

export const mod = 'ControlOrMeta';

/** A page with the app ready and some files in the in-memory disk. */
export const test = base.extend({
  app: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/');
    await page.waitForFunction(() => window.mdlite?.workbench.ready);
    const app = {
      page,
      errors,
      async write(path, text) { await page.evaluate(([p, t]) => window.mdlite.platform.writeFile(p, t), [path, text]); },
      async open(path, text, options) {
        if (text !== undefined) await this.write(path, text);
        await page.evaluate(([p, o]) => window.mdlite.workbench.openPath(p, o), [path, options]);
        await expect(page.locator('.p-doc-title')).toHaveText(path.split('/').pop().replace(/\.md$/, ''));
      },
      file(path) { return page.evaluate((p) => window.mdlite.platform.file(p)?.text ?? null, path); },
      tabs() { return page.evaluate(() => window.mdlite.workbench.pane.tabs.map((tab) => ({ title: tab.doc.path ?? tab.doc.origin, mode: tab.mode, dirty: tab.doc.dirty }))); },
      editorText() { return page.evaluate(() => window.mdlite.view.editor.view.state.doc.toString()); },
      docText() { return page.evaluate(() => window.mdlite.workbench.doc.text); },
    };
    await use(app);
    expect(errors).toEqual([]);
  },
});

export { expect };
