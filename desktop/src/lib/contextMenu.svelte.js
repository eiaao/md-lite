// The menu under the pointer and the place of a file: one of each for the window.

/** `target` is `{ tab }`, `{ path, recent? }` for a file that is read here, `{ node }` for any other, or `{ folder, root? }`. */
export const contextMenu = $state({ target: null, x: 0, y: 0 });

export function openMenu(event, target) {
  event.preventDefault();
  Object.assign(contextMenu, { target, x: event.clientX, y: event.clientY });
}

export const filePlace = $state({ tab: null, x: 0, y: 0 });

export function openPlace(event, tab) {
  const box = event.currentTarget.getBoundingClientRect();
  Object.assign(filePlace, { tab, x: box.left, y: box.bottom + 4 });
}
