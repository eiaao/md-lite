<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import { kindOfName, viewerOf } from '../lib/fileTypes.js';
  import { contextMenu } from '../lib/contextMenu.svelte.js';
  import { canCopyAll } from '../lib/workbench.svelte.js';
  const wb = getContext('wb');
  let menu = $state();
  const target = $derived(contextMenu.target);
  const tab = $derived(target?.tab);
  const pane = $derived(tab && wb.paneOf(tab));
  const two = $derived(wb.panes.length === 2);
  const alone = $derived(!two && pane?.tabs.length === 1);

  // A popover closes by itself on Escape and on a click elsewhere.
  $effect(() => {
    if (!target) return;
    menu.showPopover();
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(contextMenu.x, window.innerWidth - width - 4)}px`;
    menu.style.top = `${Math.max(4, Math.min(contextMenu.y, window.innerHeight - height - 4))}px`;
  });

  function run(action) {
    menu.hidePopover();
    const done = action();
    if (done instanceof Promise) wb.act(done);
  }
</script>

{#snippet item(label, action, keys = '', disabled = false)}
  <button role="menuitem" {disabled} onclick={() => run(action)}><span>{label}</span>{#if keys}<kbd>{keys}</kbd>{/if}</button>
{/snippet}

{#snippet place(path)}
  {@render item(t('Mostrar en la carpeta'), () => wb.invoke('reveal_in_folder', { path }))}
  {@render item(t('Copiar ruta'), () => navigator.clipboard.writeText(path))}
{/snippet}

{#snippet paper(source)}
  {@render item(t('Exportar como HTML…'), () => wb.export(source, 'html'))}
  {#if wb.platform.windows}{@render item(t('Exportar como PDF…'), () => wb.export(source, 'pdf'))}{/if}
  {@render item(t('Imprimir…'), () => wb.print(source), source.tab === wb.tab ? 'Ctrl+P' : '')}
{/snippet}

{#snippet terminal(folder, keys = '')}
  {@render item(t('Abrir en Terminal'), () => wb.openTerminal(folder), keys)}
{/snippet}

{#snippet favorite(path)}
  {@render item(wb.recent.favorites.includes(path) ? t('Quitar de favoritos') : t('Añadir a favoritos'), () => wb.toggleFavorite(path))}
{/snippet}

<div id="context-menu" class="menu" popover="auto" role="menu" bind:this={menu} ontoggle={(event) => { if (event.newState === 'closed') contextMenu.target = null; }}>
  {#if pane}
    {const path = $derived(tab.doc.path)}
    {@render item(t('Guardar'), () => wb.save(tab), 'Ctrl+S', tab.doc.readOnly)}
    {@render item(t('Guardar como…'), () => wb.saveAs(tab), 'Ctrl+Shift+S')}
    {#if path}
      {@render item(t('Duplicar'), () => wb.duplicate(path))}
      {@render item(t('Historial de versiones…'), () => wb.showHistory(tab), '', tab.doc.readOnly)}
    {/if}
    <hr>
    {#if tab.doc.origin !== 'blank' && !tab.doc.viewer}
      {@render paper({ tab })}
      {@render item(t('Presentar'), () => wb.present(tab), 'Ctrl+Alt+Enter', tab.doc.kind !== 'markdown')}
      <hr>
    {/if}
    {@render item(t('Mover al panel izquierdo'), () => wb.moveTab(tab, { side: 'left' }), 'Ctrl+Alt+←', alone || (two && pane === wb.panes[0]))}
    {@render item(t('Mover al panel derecho'), () => wb.moveTab(tab, { side: 'right' }), 'Ctrl+Alt+→', alone || (two && pane === wb.panes[1]))}
    {@render item(t('Mover a una ventana nueva'), () => wb.moveToWindow(tab), 'Ctrl+Alt+N', wb.tabs.length < 2)}
    {@render item(t('Nueva ventana'), () => wb.newWindow(), 'Ctrl+Shift+N')}
    <hr>
    {@render item(t('Copiar todo el texto'), () => wb.copyAll(tab), tab === wb.tab ? 'Ctrl+Shift+C' : '', !canCopyAll(tab.doc))}
    {#if path}
      {@render favorite(path)}
      {@render place(path)}
    {:else if tab.doc.link}
      {const { link } = $derived(tab.doc)}
      {@render item(t('Abrir en el navegador'), () => wb.invoke('open_external', { url: link }))}
      {@render item(t('Copiar enlace'), () => navigator.clipboard.writeText(link))}
    {/if}
    {@render terminal(wb.folderOf(tab.doc), 'Ctrl+Alt+O')}
    <hr>
    {@render item(t('Cerrar pestaña'), () => wb.closeTab(tab), 'Ctrl+W')}
    {@render item(t('Cerrar las demás'), () => wb.closeOthers(tab), '', pane.tabs.length < 2)}
  {:else if target?.path}
    {const path = $derived(target.path)}
    {@render item(t('Abrir'), () => wb.openPath(path))}
    {@render item(t('Abrir en una pestaña nueva'), () => wb.openPath(path, { newTab: true }))}
    {@render item(t('Abrir a la derecha'), () => wb.openPath(path, { side: 'right', dropped: true }))}
    <hr>
    {@render item(t('Guardar una copia como…'), () => wb.saveCopy(path))}
    {@render item(t('Duplicar'), () => wb.duplicate(path))}
    <hr>
    {#if !viewerOf(kindOfName(path))}
      {@render paper({ path })}
      <hr>
      {@render item(t('Copiar todo el texto'), () => wb.copyFile(path))}
    {/if}
    {@render favorite(path)}
    {@render place(path)}
    {@render terminal(wb.folderOf({ path }))}
    {#if target.recent}
      <hr>
      {@render item(t('Quitar de recientes'), () => wb.invoke('remove_recent_file', { path }))}
      {@render item(t('Vaciar la lista de recientes'), () => wb.invoke('clear_recent_files'))}
    {/if}
  {:else if target?.node}
    {const { path, open } = $derived(target.node)}
    {#if open === 'system'}{@render item(t('Abrir con la aplicación predeterminada'), () => wb.invoke('open_with_system', { path }))}{/if}
    {@render place(path)}
    {@render terminal(wb.folderOf({ path }))}
  {:else if target?.folder}
    {const path = $derived(target.folder)}
    {#if target.root}
      {@render item(t('Actualizar carpeta'), () => wb.refreshWorkspace())}
      {@render item(t('Cerrar carpeta'), () => wb.closeFolder())}
    {:else}
      {@render item(t('Usar como carpeta de trabajo'), () => wb.openFolder(path))}
    {/if}
    <hr>
    {@render place(path)}
    {@render terminal(path)}
  {/if}
</div>
