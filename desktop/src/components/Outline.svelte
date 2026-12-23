<script>
  import { getContext, tick, untrack } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  import { fold } from '../lib/folder.svelte.js';
  const view = getContext('view');
  const pane = getContext('pane');
  let query = $state('');
  let filtering = $state(false);
  let hovered = false;
  let scroller = $state();

  // Keyed by tab in Pane.svelte.
  const tab = untrack(() => pane.selected);
  const outline = $derived(tab.outline);
  const { collapsed } = tab;
  const min = $derived(Math.min(...outline.map((item) => item.level), 6));
  // Headings followed by a deeper one, by heading index.
  const parents = $derived(new Set(outline.filter((item, i) => outline[i + 1]?.level > item.level).map((item) => item.index)));

  const visible = $derived.by(() => {
    const q = fold(query.trim());
    const result = [];
    let hideBelow = null;
    for (const item of outline) {
      if (q) { if (fold(item.title).includes(q)) result.push(item); continue; }
      if (hideBelow !== null && item.level > hideBelow) continue;
      hideBelow = collapsed.has(item.index) ? item.level : null;
      result.push(item);
    }
    return result;
  });

  // The row that owns the current position, even when it is folded away.
  const active = $derived.by(() => {
    let current = view.currentHeading;
    if (current !== null && !visible.some((item) => item.index === current)) {
      let level = outline[current]?.level ?? 1;
      // The current heading can be from the page shown a moment ago; then it is out of range.
      for (let i = Math.min(current, outline.length) - 1; i >= 0; i--) {
        if (outline[i].level < level) {
          if (visible.some((item) => item.index === i)) { current = i; break; }
          level = outline[i].level;
        }
      }
    }
    return current;
  });

  /** Follows the reading once it pauses, and never while the pointer is on the list. */
  $effect(() => {
    void active;
    const timer = setTimeout(async () => {
      await tick();
      if (!hovered) scroller?.querySelector('.outline-row.active')?.scrollIntoView({ block: 'nearest' });
    }, 350);
    return () => clearTimeout(timer);
  });

  function toggleAll() {
    if (collapsed.size) collapsed.clear();
    else for (const index of parents) collapsed.add(index);
  }
  function toggle(item) {
    if (collapsed.has(item.index)) collapsed.delete(item.index); else collapsed.add(item.index);
  }
</script>

<aside class="p-outline" role="navigation" aria-label={t('EN ESTA PÁGINA')} onpointerenter={() => { hovered = true; }} onpointerleave={() => { hovered = false; }}>
  <div class="outline-head">
    <span class="section-label">{t('EN ESTA PÁGINA')}</span>
    <span class="spacer"></span>
    {#if parents.size}
      {const label = $derived(collapsed.size ? t('Expandir todo') : t('Contraer todo'))}
      <button class="p-collapse-all icon-button tiny" data-tip={label} aria-label={label} onclick={toggleAll}><Icon name={collapsed.size ? 'expand' : 'collapse'} size={12} /></button>
    {/if}
    {#if outline.length}
      <button class="p-outline-search icon-button tiny" class:active={filtering} aria-pressed={filtering} data-tip={t('Filtrar títulos')} aria-label={t('Filtrar títulos')} onclick={() => { filtering = !filtering; if (!filtering) query = ''; }}><Icon name="search" size={12} /></button>
    {/if}
  </div>
  {#if filtering || outline.length > 14}
    <div class="search-box"><Icon name="search" size={11} /><input class="p-outline-filter" type="text" spellcheck="false" placeholder={t('Filtrar títulos')} aria-label={t('Filtrar títulos')} bind:value={query} onkeydown={(event) => { if (event.key === 'Escape') query = ''; }}></div>
  {/if}
  <div class="outline-list" bind:this={scroller}>
    {#each visible as item (item.index)}
      <div class="outline-row depth-{Math.min(item.level - min, 2)}" class:active={item.index === active} style:--depth={Math.min(4, item.level - min)} title={item.title}
        onclick={() => view.navigate(item)} role="button" tabindex="-1" onkeydown={() => {}}>
        <span class="rail"></span>
        <button class="chevron" class:closed={collapsed.has(item.index)} hidden={query.trim() || !parents.has(item.index)}
          onclick={(event) => { event.stopPropagation(); toggle(item); }}><Icon name="chevron" size={10} /></button>
        <span class="label">{item.title}</span>
      </div>
    {:else}
      <p class="empty">{outline.length ? t('Nada coincide.') : t('Los títulos aparecerán aquí.')}</p>
    {/each}
  </div>
</aside>
