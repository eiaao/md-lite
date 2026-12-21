<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  import WorkspaceTree from './WorkspaceTree.svelte';
  import Outline from './Outline.svelte';
  import Recent from './Recent.svelte';
  let { actions } = $props();
  const wb = getContext('wb');
  let scroller = $state();
</script>

<aside id="sidebar">
  <div class="brand">
    <div class="brand-mark"><Icon name="book" /></div>
    <div>
      <div class="brand-name">MD Lite</div>
      <div class="brand-tag">{t('Un pequeño espacio para leer, escribir, programar')}</div>
    </div>
  </div>
  <button class="primary-action" id="open-button" onclick={actions.openDialog}><Icon name="plus" /><span>{t('Abrir documento')}</span><kbd>Ctrl+O</kbd></button>
  <div class="actions">
    <button id="new-button" title="{t('Nueva nota')} · Ctrl+N" onclick={actions.newNote}><Icon name="note" /><span>{t('Nueva nota')}</span></button>
    <button id="paste-button" title="{t('Pegar Markdown')} · Ctrl+Shift+V" onclick={actions.openPaste}><Icon name="clipboard" /><span>{t('Pegar')}</span></button>
  </div>
  <nav class="sidebar-scroll" bind:this={scroller}>
    <WorkspaceTree openFolder={actions.openFolder} />
    <Outline {scroller} />
    <Recent />
  </nav>
  <div class="sidebar-foot">
    <span class="live-dot"></span><span>{t('Lectura local')}</span>
    <button id="sidebar-settings" class="link-button" title="{t('Preferencias')} · Ctrl+," onclick={actions.openSettings}><Icon name="gear" /><span>{t('Ajustes')}</span></button>
  </div>
</aside>
