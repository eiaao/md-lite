<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import { titleOf } from '../lib/workbench.svelte.js';
  import Icon from './Icon.svelte';
  import { iconOf } from '../lib/fileTypes.js';
  let { pane } = $props();
  const wb = getContext('wb');
</script>

<nav id="tabs" hidden={pane.tabs.length < 2}>
  {#each pane.tabs as tab (tab.tabId)}
    <div class="tab" class:active={tab === pane.selected} title={tab.doc.path ?? titleOf(tab.doc)} role="tab" tabindex="-1" aria-selected={tab === pane.selected}
      onmousedown={(event) => { if (event.button === 1) { event.preventDefault(); wb.act(wb.closeTab(tab)); } }}
      onclick={() => wb.select(tab)} onkeydown={() => {}}>
      <Icon name={iconOf(tab.doc.kind)} size={12} /><span class="tab-title">{titleOf(tab.doc)}</span>
      {#if tab.doc.dirty}<span class="tab-dot"></span>{/if}
      <button class="tab-close" title="{t('Cerrar pestaña')} · Ctrl+W" onclick={(event) => { event.stopPropagation(); wb.act(wb.closeTab(tab)); }}><Icon name="close" size={11} /></button>
    </div>
  {/each}
  <button class="tab-new" title="{t('Nueva pestaña')} · Ctrl+T" onclick={() => wb.newTab()}><Icon name="plus" size={13} /></button>
</nav>
