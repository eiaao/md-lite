<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import { titleOf } from '../lib/workbench.svelte.js';
  import Icon from './Icon.svelte';
  import { iconOf } from '../lib/fileTypes.js';
  import { startDrag } from '../lib/drag.js';
  import { openMenu, openPlace } from '../lib/contextMenu.svelte.js';
  let { pane } = $props();
  const wb = getContext('wb');
  const two = $derived(wb.panes.length === 2);
  let list = $state();
  // Every document has a tab, so it can be closed there; a lone empty tab needs none.
  const lone = $derived(!two && pane.tabs.length < 2 && pane.selected?.doc.origin === 'blank');
  // With more tabs than fit, the one in front is in sight.
  $effect(() => { if (pane.selected && !lone) list.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); });
  // Undefined when nothing is dragged over this strip; null is its end.
  const before = $derived(wb.dropTarget?.pane === pane ? wb.dropTarget.before : undefined);
</script>

<nav class="p-tabs" hidden={lone}>
  <div class="tab-list" bind:this={list} onwheel={(event) => { list.scrollLeft += event.deltaX || event.deltaY; }}>
  {#each pane.tabs as tab (tab.tabId)}
    <div class="tab" class:active={tab === pane.selected} class:drop-before={tab === before} data-tab={tab.tabId} title={tab.doc.path ?? titleOf(tab.doc)} role="tab" tabindex="-1" aria-selected={tab === pane.selected}
      onpointerdown={(event) => startDrag(event, wb, { tab, title: titleOf(tab.doc) })}
      onmousedown={(event) => { if (event.button === 1) { event.preventDefault(); wb.act(wb.closeTab(tab)); } }}
      oncontextmenu={(event) => openMenu(event, { tab })}
      onclick={(event) => { if (tab === pane.selected && pane.wasFocused) openPlace(event, tab); else wb.select(tab); }} onkeydown={() => {}}>
      <Icon name={iconOf(tab.doc.kind)} size={12} /><span class="tab-title">{titleOf(tab.doc)}</span>
      {#if tab.doc.dirty}<span class="tab-dot"></span>{/if}
      <button class="tab-close" title="" data-tip="{t('Cerrar pestaña')} · Ctrl+W" aria-label={t('Cerrar pestaña')} onclick={(event) => { event.stopPropagation(); wb.act(wb.closeTab(tab)); }}><Icon name="close" size={11} /></button>
    </div>
  {/each}
  </div>
  <button class="tab-new" class:drop-before={before === null} data-tip="{t('Nueva pestaña')} · Ctrl+T" aria-label={t('Nueva pestaña')} onclick={() => wb.newTab()}><Icon name="plus" size={13} /></button>
  <span class="spacer"></span>
  <button class="p-all-tabs tab-new" data-tip="{t('Todas las pestañas')} · Ctrl+Shift+\" aria-label={t('Todas las pestañas')} onclick={() => { wb.picker = 'tabs'; }}><Icon name="list" size={13} /></button>
  {#if two}
    <button class="p-close-pane tab-new" data-tip="{t('Cerrar panel: sus pestañas pasan al otro')} · Ctrl+Alt+W" aria-label={t('Cerrar panel')} onclick={() => wb.closePane(pane)}><Icon name="closePane" size={14} /></button>
  {/if}
</nav>
