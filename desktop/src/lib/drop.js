// Where a dragged tab or file lands (macOS PaneDropDelegate): on the strip next to a tab; on the
// document, as a tab in the middle or beside it on the left or right third.

/** `{ pane, side?, before? }` for a point of the window, or null outside every pane. */
export function dropTargetAt(wb, x, y) {
  const element = document.elementFromPoint(x, y);
  const id = element?.closest('[data-pane]')?.dataset.pane;
  const pane = wb.panes.find((item) => item.id === id);
  if (!pane) return null;
  if (element.closest('.p-tabs')) {
    const tabId = element.closest('.tab')?.dataset.tab;
    return { pane, before: pane.tabs.find((tab) => tab.tabId === tabId) ?? null };
  }
  const box = element.closest('[data-pane]').getBoundingClientRect();
  const ratio = (x - box.left) / box.width;
  // With two panes there is no third place to open.
  if (wb.panes.length === 1 && ratio < 0.3) return { pane, side: 'left' };
  if (wb.panes.length === 1 && ratio > 0.7) return { pane, side: 'right' };
  return { pane };
}
