// The menu of a tab: one for the window, opened on the strip or on the title.

export const tabMenu = $state({ tab: null, x: 0, y: 0 });

export function openTabMenu(event, tab) {
  event.preventDefault();
  Object.assign(tabMenu, { tab, x: event.clientX, y: event.clientY });
}
