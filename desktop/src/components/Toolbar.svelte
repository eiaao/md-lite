<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import { titleOf } from '../lib/workbench.svelte.js';
  import Icon from './Icon.svelte';
  import { extensionOf, iconOf } from '../lib/fileTypes.js';
  let { actions } = $props();
  const wb = getContext('wb');
  const view = getContext('view');
  const doc = $derived(wb.doc);
  const extension = $derived(doc?.path ? extensionOf(doc.path) : 'md');
  const modes = [['read', 'book', 'Lectura', 'Ctrl+1'], ['edit', 'pencil', 'Editor', 'Ctrl+2'], ['source', 'code', 'Código', 'Ctrl+3'], ['split', 'split', 'Dividida', 'Ctrl+4']];
</script>

<header id="toolbar">
  <button class="icon-button" id="sidebar-button" title="{t('Mostrar u ocultar la barra lateral')} · Ctrl+\" aria-label={t('Mostrar u ocultar la barra lateral')} onclick={actions.toggleSidebar}><Icon name="sidebar" /></button>
  <div class="title">
    <span class="muted"><Icon name={iconOf(doc?.kind ?? 'markdown')} /></span><span id="doc-title">{doc ? titleOf(doc) : ''}</span>
    <span id="dirty-dot" hidden={!doc?.dirty}></span><span class="ext" hidden={doc?.dirty || !extension}>.{extension}</span>
  </div>
  <div class="spacer"></div>
  <div class="segmented" id="modes" hidden={doc?.readOnly}>
    {#each modes as [mode, iconName, label, keys] (mode)}
      <button data-mode={mode} hidden={mode === 'edit' && doc?.kind !== 'markdown'} class:active={wb.tab?.mode === mode} aria-pressed={wb.tab?.mode === mode} title="{t(label)} · {keys}" aria-label={t(label)}
        onclick={() => view.setMode(mode)}><Icon name={iconName} /><span class="label">{t(label)}</span></button>
    {/each}
  </div>
  <button class="icon-button" id="find-button" title="{t('Buscar')} · Ctrl+F" aria-label={t('Buscar')} onclick={() => view.showFind()}><Icon name="search" /></button>
  <div class="zoom">
    <button id="zoom-out" title="{t('Reducir texto')} · Ctrl+−" onclick={() => actions.zoom(-1)}>A−</button><button id="zoom-reset" title="{t('Tamaño original')} · Ctrl+0" onclick={() => actions.zoom(0)}>{wb.prefs.values.fontSize}</button><button id="zoom-in" title="{t('Aumentar texto')} · Ctrl++" onclick={() => actions.zoom(1)}>A+</button>
  </div>
  <button class="icon-button" id="star-button" title={t('Dejar una estrella en GitHub')} aria-label={t('Dejar una estrella en GitHub')} onclick={actions.star}><Icon name="star" /></button>
  <button class="icon-button" id="settings-button" title="{t('Preferencias')} · Ctrl+," aria-label={t('Preferencias')} onclick={actions.openSettings}><Icon name="sliders" /></button>
</header>
