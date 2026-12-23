<script>
  // A picture that fits the pane until it is zoomed, by the buttons, Ctrl and the wheel, or a double click.
  import { getContext, onMount, tick, untrack } from 'svelte';
  import { extensionOf } from '../lib/fileTypes.js';
  let { tab, url, details, fail } = $props();
  const wb = getContext('wb');
  let box = $state(), picture = $state(), source = $state(null);
  let width = $state(0), height = $state(0);
  let size = $state.raw(null);
  /** Null while it fits. */
  let zoomed = $state(null);
  const MARGIN = 32;
  const bounded = (scale) => Math.min(32, Math.max(0.02, scale));
  // Small pictures keep their size.
  const fitting = $derived(size ? bounded(Math.min(1, (width - MARGIN) / size.width, (height - MARGIN) / size.height)) : 1);
  const scale = $derived(zoomed ?? fitting);

  onMount(() => {
    const { path } = tab.doc;
    // The web view has no decoder for these; Windows does.
    if (!/^(tiff?|hei[cf])$/i.test(extensionOf(path))) { source = url; return; }
    let gone = false;
    wb.invoke('picture_png', { path }).then((png) => { if (!gone) source = URL.createObjectURL(new Blob([png], { type: 'image/png' })); }, (error) => { console.error(error); if (!gone) fail(); });
    return () => { gone = true; if (source) URL.revokeObjectURL(source); };
  });

  function loaded() {
    size = { width: picture.naturalWidth, height: picture.naturalHeight };
    details(`${size.width} × ${size.height}`);
  }

  /** Keeps the part of the picture under `x`, `y` where it is. */
  async function setScale(next, x, y) {
    const before = picture.getBoundingClientRect();
    zoomed = bounded(next);
    await tick();
    const after = picture.getBoundingClientRect();
    box.scrollLeft += after.left + (x - before.left) / before.width * after.width - x;
    box.scrollTop += after.top + (y - before.top) / before.height * after.height - y;
  }

  function zoom(steps) {
    const { left, top } = box.getBoundingClientRect();
    return setScale(scale * 1.25 ** steps, left + width / 2, top + height / 2);
  }
  const fit = () => { zoomed = null; };
  untrack(() => { tab.viewer = { zoom, fit }; });

  function wheel(event) {
    if (!event.ctrlKey || !size) return;
    event.preventDefault();
    setScale(scale * 1.25 ** (-event.deltaY / 100), event.clientX, event.clientY);
  }

  /** Between the whole picture and its real size. */
  const toggle = (event) => { if (zoomed !== null || fitting >= 1) fit(); else setScale(1, event.clientX, event.clientY); };
</script>

<div class="picture" bind:this={box} bind:clientWidth={width} bind:clientHeight={height} onwheel={wheel}>
  {#if source}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <img alt="" draggable="false" src={source} bind:this={picture} onload={loaded} onerror={fail} ondblclick={toggle}
      style:width={size && `${size.width * scale}px`} style:visibility={size ? null : 'hidden'}>
  {/if}
</div>
