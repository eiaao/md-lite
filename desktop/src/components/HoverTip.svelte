<script>
  // The name of a control (`data-tip`), shown just below it soon after the pointer rests there. The
  // system's own tooltips take longer and leave no say in when they appear. In the top layer nothing
  // covers or clips it.
  import { onMount } from 'svelte';
  /** How long the pointer rests on the first control; moving on to the next one shows its tip at once. */
  const DELAY = 400;
  const NEXT = 300;
  const GAP = 6;
  let tip = $state();
  let control = null, pending = null, shown = false, lastShown = -Infinity;

  function show() {
    tip.textContent = control.dataset.tip;
    tip.showPopover();
    shown = true;
    const at = control.getBoundingClientRect(), { width, height } = tip.getBoundingClientRect();
    const below = at.bottom + GAP;
    tip.style.left = `${Math.max(4, Math.min(at.left + at.width / 2 - width / 2, window.innerWidth - width - 4))}px`;
    tip.style.top = `${below + height <= window.innerHeight ? below : at.top - GAP - height}px`;
  }

  function hide() {
    clearTimeout(pending);
    if (!shown) return;
    tip.hidePopover();
    shown = false;
    lastShown = performance.now();
  }

  function over({ target }) {
    const next = target.closest('[data-tip]');
    if (next === control) return;
    const follows = shown || performance.now() - lastShown < NEXT;
    hide();
    control = next;
    if (!control) return;
    if (follows) show(); else pending = setTimeout(show, DELAY);
  }

  function leave() { hide(); control = null; }

  /** A click or a key means the control was found; a scroll moves it away. */
  function used() { hide(); lastShown = -Infinity; }

  onMount(() => {
    const root = document.documentElement;
    const uses = ['pointerdown', 'keydown', 'wheel'];
    document.addEventListener('pointerover', over);
    root.addEventListener('pointerleave', leave);
    window.addEventListener('blur', leave);
    for (const name of uses) window.addEventListener(name, used, { capture: true, passive: true });
    return () => {
      hide();
      document.removeEventListener('pointerover', over);
      root.removeEventListener('pointerleave', leave);
      window.removeEventListener('blur', leave);
      for (const name of uses) window.removeEventListener(name, used, { capture: true });
    };
  });
</script>

<div id="hover-tip" role="tooltip" popover="manual" bind:this={tip}></div>
