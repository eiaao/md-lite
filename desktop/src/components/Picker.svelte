<script>
  // A box to type in and a list to choose from with the arrows (quick open, search, all tabs).
  import { getContext, onMount, tick } from 'svelte';
  import Icon from './Icon.svelte';
  let { name, icon, placeholder, query = $bindable(''), selected = $bindable(0), items, key, group = () => '', row, pick, empty, note = '', foot = '' } = $props();
  const wb = getContext('wb');
  let dialog = $state(), input = $state(), list = $state();

  onMount(() => { dialog.showModal(); input.focus(); });
  $effect(() => { void items; const at = selected; tick().then(() => list?.querySelectorAll('.picker-row')[at]?.scrollIntoView({ block: 'nearest' })); });

  function choose(item, event) {
    dialog.close();
    pick(item, event);
  }

  function keydown(event) {
    // Enter that ends an input method's composition chooses nothing.
    if (event.isComposing) return;
    const keys = {
      ArrowDown: () => { selected = Math.min(selected + 1, items.length - 1); },
      ArrowUp: () => { selected = Math.max(selected - 1, 0); },
      Enter: () => { if (items[selected]) choose(items[selected], event); },
    };
    if (!keys[event.key]) return;
    event.preventDefault();
    keys[event.key]();
  }
</script>

<!-- Another list may already have taken this one's place. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog class="picker" data-picker={name} bind:this={dialog} onclose={() => { if (wb.picker === name) wb.picker = null; }} onclick={(event) => { if (event.target === dialog) dialog.close(); }}>
  <div class="picker-head">
    <Icon name={icon} size={15} />
    <input type="text" spellcheck="false" {placeholder} aria-label={placeholder} bind:this={input} bind:value={query} oninput={() => { selected = 0; }} onkeydown={keydown}>
    <span class="count">{note}</span>
  </div>
  {#if items.length}
    <div class="picker-list" bind:this={list}>
      {#each items as item, i (key(item))}
        {const label = $derived(group(item))}
        {#if label && (i === 0 || group(items[i - 1]) !== label)}<div class="picker-group">{label}</div>{/if}
        <div class="picker-row" class:selected={i === selected} role="option" tabindex="-1" aria-selected={i === selected} onclick={(event) => choose(item, event)}>{@render row(item)}</div>
      {/each}
    </div>
    {#if foot}<div class="picker-foot">{foot}</div>{/if}
  {:else}
    <p class="picker-empty">{empty}</p>
  {/if}
</dialog>
