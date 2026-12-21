import { createMemoryPlatform } from '../../src/platform/memory.js';
import { Workbench } from '../../src/lib/workbench.svelte.js';

/** Lets queued promise callbacks run (fake timers leave microtasks alone). */
export async function settle(rounds = 20) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

/** Waits for `predicate`, letting promises run between checks. */
export async function until(predicate, label = 'condition') {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise((resolve) => queueMicrotask(resolve));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

export const calls = (platform, cmd) => platform.state.calls.filter((call) => call.cmd === cmd);

export async function setup(options = {}) {
  const platform = createMemoryPlatform({ files: { '/docs/a.md': 'alpha\n', '/docs/b.md': 'beta\n' }, ...options });
  const workbench = new Workbench(platform);
  await workbench.init();
  return { platform, workbench };
}

export async function openFile(workbench, path, options) {
  await workbench.openPath(path, options);
  return workbench.tabs.find((tab) => tab.doc.path === path);
}
