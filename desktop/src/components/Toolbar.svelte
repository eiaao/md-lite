<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import { titleOf } from '../lib/workbench.svelte.js';
  import Icon from './Icon.svelte';
  import { extensionOf, iconOf } from '../lib/fileTypes.js';
  import { openTabMenu } from '../lib/tabMenu.svelte.js';
  let { actions } = $props();
  const wb = getContext('wb');
  const view = getContext('view');
  const pane = getContext('pane');
  const tab = $derived(pane.selected);
  const doc = $derived(tab?.doc);
  // The sidebar button belongs to the first pane, what every pane shares to the last.
  const first = $derived(wb.panes[0] === pane || wb.focusMode);
  const last = $derived(wb.panes.at(-1) === pane || wb.focusMode);
  const extension = $derived(doc?.path ? extensionOf(doc.path) : 'md');
  const modes = [['read', 'book', 'Lectura', 'Ctrl+1'], ['edit', 'pencil', 'Editor', 'Ctrl+2'], ['source', 'code', 'Código', 'Ctrl+3'], ['split', 'split', 'Dividida', 'Ctrl+4']];
</script>

<header class="p-toolbar">
  <button class="p-sidebar-button icon-button" hidden={!first} title="{t('Mostrar u ocultar la barra lateral')} · Ctrl+\" aria-label={t('Mostrar u ocultar la barra lateral')} onclick={actions.toggleSidebar}><Icon name="sidebar" /></button>
  <div class="title" role="presentation" oncontextmenu={(event) => openTabMenu(event, tab)}>
    <span class="muted"><Icon name={iconOf(doc?.kind ?? 'markdown')} /></span><span class="p-doc-title">{doc ? titleOf(doc) : ''}</span>
    <span class="p-dirty-dot" hidden={!doc?.dirty}></span><span class="ext" hidden={doc?.dirty || !extension}>.{extension}</span>
  </div>
  <div class="spacer"></div>
  <div class="p-modes segmented" hidden={doc?.readOnly}>
    {#each modes as [mode, iconName, label, keys] (mode)}
      <button data-mode={mode} hidden={mode === 'edit' && doc?.kind !== 'markdown'} class:active={tab?.mode === mode} aria-pressed={tab?.mode === mode} title="{t(label)} · {keys}" aria-label={t(label)}
        onclick={() => view.setMode(mode)}><Icon name={iconName} /><span class="label">{t(label)}</span></button>
    {/each}
  </div>
  <button class="p-find-button icon-button" title="{t('Buscar')} · Ctrl+F" aria-label={t('Buscar')} onclick={() => view.showFind()}><Icon name="search" /></button>
  <div class="zoom" hidden={!last}>
    <button class="p-zoom-out" title="{t('Reducir texto')} · Ctrl+−" onclick={() => actions.zoom(-1)}>A−</button><button class="p-zoom-reset" title="{t('Tamaño original')} · Ctrl+0" onclick={() => actions.zoom(0)}>{wb.prefs.values.fontSize}</button><button class="p-zoom-in" title="{t('Aumentar texto')} · Ctrl++" onclick={() => actions.zoom(1)}>A+</button>
  </div>
  <button class="p-pin-button icon-button" class:active={wb.floating} hidden={!last} aria-pressed={wb.floating} title={t('Mantener encima')} aria-label={t('Mantener encima')} onclick={() => wb.act(wb.setFloating(!wb.floating))}><Icon name="pin" /></button>
  <button class="p-star-button icon-button" hidden={!last} title={t('Dejar una estrella en GitHub')} aria-label={t('Dejar una estrella en GitHub')} onclick={actions.star}><Icon name="star" /></button>
  <button class="p-settings-button icon-button" hidden={!last} title="{t('Preferencias')} · Ctrl+," aria-label={t('Preferencias')} onclick={actions.openSettings}><Icon name="sliders" /></button>
</header>
