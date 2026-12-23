// The native side: every command and event in contract.md goes through `invoke` and `listen`.
// Only dialogs, file drops and the local asset protocol are called directly from here.

import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import * as dialog from '@tauri-apps/plugin-dialog';

export function createTauriPlatform() {
  const current = getCurrentWindow();
  return {
    windowLabel: current.label,
    windows: navigator.userAgent.includes('Windows'),
    invoke,
    /** Events sent to this window and broadcasts to every window. */
    listen(event, handler) { return current.listen(event, handler); },

    /** The chosen files; none when cancelled. No filter: Makefile and .env have no extension to list. */
    async openDialog() {
      return (await dialog.open({ multiple: true, directory: false })) ?? [];
    },
    async saveDialog(defaultPath, extension) {
      const name = extension === 'md' ? 'Markdown' : extension.toUpperCase();
      return dialog.save({ defaultPath, filters: extension ? [{ name, extensions: [extension] }] : [] });
    },
    async folderDialog() {
      const result = await dialog.open({ multiple: false, directory: true });
      return typeof result === 'string' ? result : null;
    },
    /** Three-way question. Resolves to 'yes', 'no' or 'cancel'. */
    async ask3(message, detail, labels) {
      const result = await dialog.message(`${message}\n\n${detail}`, {
        kind: 'warning',
        buttons: { yes: labels.yes, no: labels.no, cancel: labels.cancel },
      });
      if (result === labels.yes || result === 'Yes') return 'yes';
      if (result === labels.no || result === 'No') return 'no';
      return 'cancel';
    },
    confirm(text, okLabel, cancelLabel) { return dialog.confirm(text, { okLabel, cancelLabel }); },
    async message(text, title) { await dialog.message(text, { title }); },
    /** `version` tells apart what a file held at different times. */
    assetURL(path, version) { return convertFileSrc(path) + (version ? `?${version}` : ''); },
    /** Files dragged over the window: `over(point)`, `leave()`, `drop(paths, point)`, points as in the page. */
    onDrop({ over, leave, drop }) {
      current.onDragDropEvent(({ payload }) => {
        if (payload.type === 'leave') { leave(); return; }
        const point = { x: payload.position.x / window.devicePixelRatio, y: payload.position.y / window.devicePixelRatio };
        if (payload.type === 'drop') drop(payload.paths, point); else over(point);
      });
    },
  };
}
