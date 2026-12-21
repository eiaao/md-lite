// The native side: every command and event in contract.md goes through `invoke` and `listen`.
// Only dialogs, file drops and the local asset protocol are called directly from here.

import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import * as dialog from '@tauri-apps/plugin-dialog';

const markdownFilter = [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd', 'txt'] }];

export function createTauriPlatform() {
  const current = getCurrentWindow();
  return {
    windowLabel: current.label,
    invoke,
    /** Events sent to this window and broadcasts to every window. */
    listen(event, handler) { return current.listen(event, handler); },

    async openDialog() {
      const result = await dialog.open({ multiple: false, directory: false, filters: markdownFilter });
      return typeof result === 'string' ? result : null;
    },
    async saveDialog(defaultPath) {
      return dialog.save({ defaultPath, filters: [{ name: 'Markdown', extensions: ['md'] }] });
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
    assetURL(path) { return convertFileSrc(path); },
    onDrop(handler) {
      current.onDragDropEvent((event) => {
        if (event.payload.type === 'drop' && event.payload.paths?.length) handler(event.payload.paths);
      });
    },
  };
}
