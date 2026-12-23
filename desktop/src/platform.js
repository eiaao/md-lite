// The native shell (Tauri) when present; otherwise an in-memory stand-in for the browser preview.

import { createTauriPlatform } from './platform/tauri.js';
import { createMemoryPlatform } from './platform/memory.js';
import { welcome } from './welcome.js';

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export function createPlatform() {
  if (isTauri) return createTauriPlatform();
  // Tests may set `window.__DOCDAZI_MEMORY__` (preferences, files) before the page loads.
  return createMemoryPlatform({ files: { '/memory/sample.md': welcome.en }, ...window.__DOCDAZI_MEMORY__ });
}
