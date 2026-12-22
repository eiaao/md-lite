// Dragging a tab, or a file of the sidebar, with pointer events: HTML drag and drop does not work
// next to the native file drops of the window.

import { dropTargetAt } from './drop.js';

const THRESHOLD = 5;
/** How often another window is told that the pointer is over it. */
const OUTSIDE_DELAY = 80;

/** `item` is `{ tab, title }` or `{ path, title }`. Only tabs can go to another window. */
export function startDrag(event, wb, item) {
  if (event.button !== 0 || event.target.closest('.tab-close')) return;
  const source = event.currentTarget;
  const { pointerId, clientX, clientY } = event;
  let ghost = null;
  let lastOutside = 0;

  const inside = (e) => e.clientX >= 0 && e.clientY >= 0 && e.clientX < window.innerWidth && e.clientY < window.innerHeight;

  function move(e) {
    if (!ghost) {
      if (Math.hypot(e.clientX - clientX, e.clientY - clientY) < THRESHOLD) return;
      // Captured, the pointer is still heard outside the window.
      source.setPointerCapture(pointerId);
      ghost = Object.assign(document.createElement('div'), { id: 'drag-ghost', textContent: item.title });
      document.body.append(ghost);
    }
    ghost.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 10}px)`;
    wb.dropTarget = inside(e) ? dropTargetAt(wb, e.clientX, e.clientY) : null;
    if (item.tab && !inside(e) && Date.now() - lastOutside > OUTSIDE_DELAY) {
      lastOutside = Date.now();
      wb.act(wb.invoke('window_under_pointer', { windowLabel: wb.windowLabel }));
    }
  }

  async function dropOutside() {
    const over = await wb.invoke('window_under_pointer', { windowLabel: wb.windowLabel });
    if (over) await wb.moveToWindow(item.tab, { toLabel: over.windowLabel, at: { x: over.x, y: over.y } });
  }

  function end(e) {
    for (const [name, handler] of listeners) window.removeEventListener(name, handler, true);
    if (!ghost) return;
    ghost.remove();
    wb.dropTarget = null;
    // The click that ends a drag does not also select or open what was dragged.
    window.addEventListener('click', swallow, true);
    const settle = () => setTimeout(() => window.removeEventListener('click', swallow, true));
    if (e.type === 'keydown') window.addEventListener('pointerup', settle, { once: true, capture: true });
    else settle();
    if (e.type !== 'pointerup' || wb.frozen) return;
    if (!inside(e)) { if (item.tab) wb.act(dropOutside()); return; }
    const target = dropTargetAt(wb, e.clientX, e.clientY);
    if (!target) return;
    if (item.path) wb.act(wb.openPaths([item.path], target));
    // Closed by its own save question or a change on disk while it was dragged.
    else if (wb.paneOf(item.tab)) wb.moveTab(item.tab, target);
  }

  const swallow = (e) => { e.stopPropagation(); e.preventDefault(); };
  const escape = (e) => { if (e.key === 'Escape' && ghost) { swallow(e); end(e); } };
  const listeners = [['pointermove', move], ['pointerup', end], ['pointercancel', end], ['keydown', escape]];
  for (const [name, handler] of listeners) window.addEventListener(name, handler, true);
}
