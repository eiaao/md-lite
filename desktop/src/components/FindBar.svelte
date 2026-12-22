<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  const view = getContext('view');
  let input = $state();
  $effect(() => { void view.findRequests; if (view.findOpen && input) { input.focus(); input.select(); } });
  $effect(() => { if (!view.findOpen) view.clearFindHit(); });
  function find(backwards) { if (view.findInReader(view.findTerm, backwards)) input.focus(); }
  function close() { view.findOpen = false; }
</script>

<div class="p-findbar" hidden={!view.findOpen}>
  <span class="muted"><Icon name="search" /></span>
  <input class="p-find-input" type="search" placeholder={t('Buscar en el documento')} bind:this={input} bind:value={view.findTerm}
    onkeydown={(event) => {
      if (event.key === 'Enter') { event.preventDefault(); find(event.shiftKey); }
      if (event.key === 'Escape') { close(); view.reader.focus({ preventScroll: true }); }
    }}>
  <span class="p-find-status">{view.findStatus}</span>
  <button class="p-find-prev icon-button tiny" onclick={() => find(true)}><Icon name="up" /></button>
  <button class="p-find-next icon-button tiny" onclick={() => find(false)}><Icon name="down" /></button>
  <button class="p-find-close icon-button tiny" onclick={close}><Icon name="close" /></button>
</div>
