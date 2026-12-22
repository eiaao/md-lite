<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  import { folderName, parentOf } from '../lib/folder.svelte.js';
  import { fileName, iconOf, kindOfName } from '../lib/fileTypes.js';
  // A new tab: drop a file here, or open, create or paste one.
  let { actions } = $props();
  const wb = getContext('wb');
  const pane = getContext('pane');
  const folders = $derived(wb.recent.folders.filter((path) => path !== wb.workspace).slice(0, 5));
  const files = $derived(wb.recent.files.slice(0, 6));
</script>

{#snippet action(icon, label, keys, run)}
  <button class="empty-action" onclick={run}><Icon name={icon} size={18} /><span>{label}</span><kbd>{keys}</kbd></button>
{/snippet}

<section class="p-empty">
  <div class="empty-page">
    <div class="empty-drop"><Icon name="drop" size={36} /><strong>{t('Suelta un Markdown aquí')}</strong><span>{t('o elige qué abrir en esta pestaña.')}</span></div>
    <div class="empty-actions">
      {@render action('folder', t('Abrir documento'), 'Ctrl+O', actions.openDialog)}
      {@render action('note', t('Nueva nota'), 'Ctrl+N', actions.newNote)}
      {@render action('clipboard', t('Pegar'), 'Ctrl+Shift+V', actions.openPaste)}
    </div>
    <button class="empty-link" onclick={actions.openLink}><Icon name="globe" size={14} />{t('Abrir enlace…')}<kbd>Ctrl+L</kbd></button>
    {#if !wb.workspace}<button class="empty-link" onclick={actions.openFolder}><Icon name="folder" size={14} />{t('Abrir carpeta de trabajo')}</button>{/if}
    {#if folders.length}
      <div class="empty-list">
        <div class="empty-label"><span>{t('CARPETAS RECIENTES')}</span><span>{t('Ctrl+clic: en una ventana nueva')}</span></div>
        {#each folders as path (path)}
          <div class="empty-row">
            <button class="empty-folder" title={path} onclick={(event) => actions.openRecentFolder(event, path)}><Icon name="folder" size={14} /><span class="name">{folderName(path)}</span><span class="where">{parentOf(path)}</span></button>
            <button class="icon-button tiny" title={t('Quitar de la lista')} aria-label="{t('Quitar de la lista')}: {folderName(path)}" onclick={() => wb.act(wb.invoke('remove_recent_folder', { path }))}><Icon name="close" size={11} /></button>
          </div>
        {/each}
      </div>
    {/if}
    {#if files.length}
      <div class="empty-list">
        <div class="empty-label"><span>{t('RECIENTES')}</span></div>
        {#each files as path (path)}
          <button class="empty-row" title={path} onclick={() => wb.act(wb.openPath(path, { pane }))}><Icon name={iconOf(kindOfName(path) ?? 'text')} size={14} /><span class="name">{fileName(path)}</span><span class="where">{parentOf(path)}</span></button>
        {/each}
      </div>
    {/if}
  </div>
</section>
