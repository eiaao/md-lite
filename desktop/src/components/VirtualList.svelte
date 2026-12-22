<script>
  // Draws only the rows on screen: a folder can hold tens of thousands of files.
  let { items, height, key, row, empty, ...rest } = $props();
  const MARGIN = 8;
  let top = $state(0);
  let visible = $state(0);
  const first = $derived(Math.max(0, Math.floor(top / height) - MARGIN));
  const shown = $derived(items.slice(first, first + Math.ceil(visible / height) + 2 * MARGIN));
</script>

<div {...rest} class="virtual" bind:clientHeight={visible} onscroll={(event) => { top = event.currentTarget.scrollTop; }}>
  {#if items.length}
    <div style:height="{items.length * height}px">
      <div style:transform="translateY({first * height}px)" style:--row="{height}px">
        {#each shown as item (key(item))}{@render row(item)}{/each}
      </div>
    </div>
  {:else}
    {@render empty?.()}
  {/if}
</div>
