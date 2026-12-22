<script>
  import { getContext, onMount, untrack } from 'svelte';
  import { t, currentLanguage } from '../i18n.svelte.js';
  import TabStrip from './TabStrip.svelte';
  import Toolbar from './Toolbar.svelte';
  import FormatBar from './FormatBar.svelte';
  import FindBar from './FindBar.svelte';
  import Reader from './Reader.svelte';
  import Editor from './Editor.svelte';
  import StatusBar from './StatusBar.svelte';
  let { pane, actions } = $props();
  const wb = getContext('wb');
  const view = getContext('view');
  let reader = $state(), article = $state(), host = $state(), panes = $state();
  let mounted = $state(false);

  onMount(() => {
    view.mount({ editorHost: host, reader, article, panes });
    mounted = true;
  });
  // Showing another tab swaps its editor state, mode and scroll in.
  $effect(() => { const selected = pane.selected; if (mounted && selected) untrack(() => view.show(selected)); });
  // The editor is read-only while the window or the shown document is frozen; undo and redo
  // check this (they bypass the transaction filter in editor.js).
  $effect(() => { const locked = wb.frozen || !!pane.selected?.doc.frozen; if (mounted) untrack(() => view.editor.setLocked(locked)); });
  // Preferences that change how the page is drawn.
  $effect(() => { void wb.prefs.values.fontSize; void view.dark; void currentLanguage(); if (mounted) untrack(() => view.render()); });
  $effect(() => { if (mounted && wb.prefs.values.remote) untrack(() => { if (view.shown && !view.shown.remote) view.showRemoteImages(); }); });

  const tab = $derived(pane.selected);
  const mode = $derived(tab?.mode ?? 'read');
  const doc = $derived(tab?.doc);

  function dragDivider(event) {
    const box = panes.getBoundingClientRect();
    const target = event.target;
    target.setPointerCapture(event.pointerId);
    let ratio = wb.prefs.values.split;
    const move = (e) => {
      ratio = Math.min(0.75, Math.max(0.25, (e.clientX - box.left) / box.width));
      panes.style.setProperty('--split', `${(ratio * 100).toFixed(1)}%`);
    };
    const up = () => { target.removeEventListener('pointermove', move); wb.act(wb.prefs.update({ split: ratio })); };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up, { once: true });
  }
</script>

<main id="main">
  <TabStrip {pane} />
  <Toolbar {actions} />
  <FormatBar hidden={mode === 'read' || view.focusMode || doc?.kind !== 'markdown'} />
  <div id="banner" hidden={!(mode === 'read' && tab?.blocked > 0 && !tab?.remote)}>
    <span id="banner-text">{t('%d imágenes remotas bloqueadas para proteger tu privacidad.', tab?.blocked ?? 0)}</span>
    <button id="banner-button" onclick={() => view.showRemoteImages()}>{t('Mostrar')}</button>
  </div>
  {#if doc?.conflict}
    <div id="conflict" class="banner">
      <span>{t('El archivo cambió en el disco mientras lo editabas.')}</span>
      <span class="spacer"></span>
      <button onclick={() => wb.act(doc.overwrite())}>{t('Conservar el mío')}</button>
      <button onclick={() => wb.act(wb.reload(tab, { ask: false }))}>{t('Usar el del disco')}</button>
      <button onclick={() => wb.act(wb.saveAs(tab))}>{t('Guardar como…')}</button>
    </div>
  {/if}
  <FindBar />
  <div id="panes" data-mode={mode} bind:this={panes} style:--split="{(wb.prefs.values.split * 100).toFixed(1)}%">
    <Editor bind:host hidden={mode === 'read'} />
    <div id="divider" role="separator" hidden={mode !== 'split'} onpointerdown={dragDivider}></div>
    <Reader bind:reader bind:article hidden={mode === 'edit' || mode === 'source'} />
  </div>
  <StatusBar />
</main>
