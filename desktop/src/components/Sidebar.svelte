<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import mark from '../../../docs/brand/docdazi-mark.svg';
  import Icon from './Icon.svelte';
  import PopMenu from './PopMenu.svelte';
  import WorkspaceTree from './WorkspaceTree.svelte';
  import Recent from './Recent.svelte';
  import Favorites from './Favorites.svelte';
  import Mentions from './Mentions.svelte';
  import { folderTitle } from '../lib/folder.svelte.js';
  let { actions } = $props();
  const wb = getContext('wb');
  const folders = $derived(wb.recent.folders);
</script>

{#snippet action(id, icon, label, keys, run)}
  <button {id} class="icon-button" data-tip="{label} · {keys}" aria-label={label} onclick={run}><Icon name={icon} /></button>
{/snippet}

<aside id="sidebar">
  <div class="sidebar-head">
    <img class="brand-mark" src={mark} alt=""><span class="brand-name">{t('DocDazi')}</span>
    <span class="spacer"></span>
    {@render action('open-button', 'folder', t('Abrir documento'), 'Ctrl+O', actions.openDialog)}
    <PopMenu id="open-more" icon="down" size={11} label={t('Más formas de abrir')}>
      <button role="menuitem" onclick={actions.openDialog}><span>{t('Archivo de este equipo…')}</span><kbd>Ctrl+O</kbd></button>
      <button role="menuitem" onclick={actions.openFolder}><span>{t('Carpeta de trabajo…')}</span><kbd>Ctrl+Shift+O</kbd></button>
      <button role="menuitem" onclick={actions.openLink}><span>{t('Abrir enlace…')}</span><kbd>Ctrl+L</kbd></button>
      <hr>
      <button role="menuitem" onclick={() => actions.openPicker('files')}><span>{t('Abrir rápido…')}</span><kbd>Ctrl+Alt+P</kbd></button>
      <button role="menuitem" onclick={() => actions.openPicker('text')}><span>{t('Buscar en la carpeta…')}</span><kbd>Ctrl+Alt+Shift+F</kbd></button>
      {#if folders.length}
        <hr>
        <div class="menu-label">{t('Carpetas recientes')}</div>
        {#each folders as path (path)}
          <button role="menuitem" class="recent-folder" title="{path}\n{t('Ctrl+clic: en una ventana nueva')}" onclick={(event) => actions.openRecentFolder(event, path)}><span>{folderTitle(path, folders)}</span></button>
        {/each}
        <hr>
        <button role="menuitem" onclick={() => wb.act(wb.invoke('clear_recent_folders'))}><span>{t('Vaciar la lista de carpetas recientes')}</span></button>
      {/if}
    </PopMenu>
    {@render action('new-button', 'note', t('Nueva nota'), 'Ctrl+N', actions.newNote)}
    {@render action('paste-button', 'clipboard', t('Pegar'), 'Ctrl+Shift+V', actions.openPaste)}
    {@render action('sidebar-settings', 'gear', t('Ajustes'), 'Ctrl+,', actions.openSettings)}
  </div>
  <!-- One per folder: the search and the open folders belong to it. -->
  {#key wb.folder}<WorkspaceTree openFolder={actions.openFolder} />{/key}
  <Favorites />
  <Mentions />
  <Recent />
</aside>
