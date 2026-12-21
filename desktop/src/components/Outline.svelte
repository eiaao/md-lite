<script>
  import { getContext, tick } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  let { scroller } = $props();
  const wb = getContext('wb');
  const view = getContext('view');
  let query = $state('');
  let list = $state();

  const tab = $derived(wb.tab);
  const outline = $derived(tab?.outline ?? []);
  const collapsed = $derived(tab?.collapsed);
  const min = $derived(Math.min(...outline.map((item) => item.level), 6));
  // Headings followed by a deeper one, by heading index.
  const parents = $derived(new Set(outline.filter((item, i) => outline[i + 1]?.level > item.level).map((item) => item.index)));
  const hasChildren = (index) => parents.has(index);

  const visible = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const result = [];
    let hideBelow = null;
    for (const item of outline) {
      if (q) { if (item.title.toLowerCase().includes(q)) result.push(item); continue; }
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

  $effect(() => {
    void active;
    tick().then(() => {
      const row = list?.querySelector('.outline-row.active');
      if (!row || !scroller) return;
      const r = row.getBoundingClientRect(), box = scroller.getBoundingClientRect();
      if (r.top < box.top) scroller.scrollTop -= box.top - r.top + 8;
      else if (r.bottom > box.bottom) scroller.scrollTop += r.bottom - box.bottom + 8;
    });
  });

  function toggleAll() {
    if (collapsed.size) collapsed.clear();
    else for (const index of parents) collapsed.add(index);
  }
  function toggle(item) {
    if (collapsed.has(item.index)) collapsed.delete(item.index); else collapsed.add(item.index);
  }
</script>

<div class="outline-head">
  <span class="section-label">{t('EN ESTA PÁGINA')}</span>
  <span class="count" id="outline-count" hidden={!outline.length}>{outline.length}</span>
  <button class="icon-button tiny" id="collapse-all" hidden={!parents.size}
    title={collapsed?.size ? t('Expandir todo') : t('Contraer todo')} onclick={toggleAll}><Icon name={collapsed?.size ? 'expand' : 'collapse'} size={12} /></button>
</div>
<input id="outline-filter" type="search" hidden={outline.length <= 10} placeholder={t('Filtrar títulos')} bind:value={query}>
<div id="outline" bind:this={list}>
  {#each visible as item (item.index)}
    <div class="outline-row depth-{Math.min(item.level - min, 2)}" class:active={item.index === active} style:--depth={Math.min(4, item.level - min)} title={item.title}
      onclick={() => view.navigate(item)} role="button" tabindex="-1" onkeydown={() => {}}>
      <span class="rail"></span>
      <button class="chevron" class:closed={collapsed.has(item.index)} hidden={query.trim() || !hasChildren(item.index)}
        onclick={(event) => { event.stopPropagation(); toggle(item); }}><Icon name="chevron" size={10} /></button>
      <span class="label">{item.title}</span>
    </div>
  {:else}
    <p class="empty">{t('Los títulos aparecerán aquí.')}</p>
  {/each}
</div>
