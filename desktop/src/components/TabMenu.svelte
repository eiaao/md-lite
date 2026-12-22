<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import { tabMenu } from '../lib/tabMenu.svelte.js';
  const wb = getContext('wb');
  let menu = $state();
  const pane = $derived(tabMenu.tab && wb.paneOf(tabMenu.tab));
  const two = $derived(wb.panes.length === 2);
  const alone = $derived(!two && pane?.tabs.length === 1);

  // A popover closes by itself on Escape and on a click elsewhere.
  $effect(() => {
    if (!tabMenu.tab) return;
    menu.showPopover();
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(tabMenu.x, window.innerWidth - width - 4)}px`;
    menu.style.top = `${Math.min(tabMenu.y, window.innerHeight - height - 4)}px`;
  });

  function run(action) {
    const { tab } = tabMenu;
    menu.hidePopover();
    action(tab);
  }
</script>

{#snippet item(label, keys, disabled, action)}
  <button role="menuitem" {disabled} onclick={() => run(action)}><span>{label}</span><kbd>{keys}</kbd></button>
{/snippet}

<div id="tab-menu" class="menu" popover="auto" role="menu" bind:this={menu} ontoggle={(event) => { if (event.newState === 'closed') tabMenu.tab = null; }}>
  {#if pane}
    {@render item(t('Mover al panel izquierdo'), 'Ctrl+Alt+←', alone || (two && pane === wb.panes[0]), (tab) => wb.moveTab(tab, { side: 'left' }))}
    {@render item(t('Mover al panel derecho'), 'Ctrl+Alt+→', alone || (two && pane === wb.panes[1]), (tab) => wb.moveTab(tab, { side: 'right' }))}
    {@render item(t('Mover a una ventana nueva'), 'Ctrl+Alt+N', wb.tabs.length < 2, (tab) => wb.act(wb.moveToWindow(tab)))}
    {@render item(t('Nueva ventana'), 'Ctrl+Shift+N', false, () => wb.act(wb.newWindow()))}
    <hr>
    {@render item(t('Cerrar pestaña'), 'Ctrl+W', false, (tab) => wb.act(wb.closeTab(tab)))}
  {/if}
</div>
