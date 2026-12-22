<script>
  // Where a document lives, folder by folder (macOS PathPopover).
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import { filePlace } from '../lib/contextMenu.svelte.js';
  import Icon from './Icon.svelte';
  const wb = getContext('wb');
  let box = $state();
  const tab = $derived(filePlace.tab);
  const path = $derived(tab?.doc.path);
  const parts = $derived(path?.split(/[\\/]/).filter(Boolean) ?? []);

  $effect(() => {
    if (!tab) return;
    box.showPopover();
    box.style.left = `${Math.min(filePlace.x, window.innerWidth - box.offsetWidth - 4)}px`;
    box.style.top = `${filePlace.y}px`;
  });

  function run(action) {
    box.hidePopover();
    wb.act(action());
  }
</script>

<div id="file-place" class="menu" popover="auto" bind:this={box} ontoggle={(event) => { if (event.newState === 'closed') filePlace.tab = null; }}>
  {#if path}
    <ol>
      {#each parts as part, i (i)}
        <li class:last={i === parts.length - 1} style:--depth={Math.min(i, 8)}><Icon name={i === parts.length - 1 ? 'file' : 'folder'} size={12} /><span>{part}</span></li>
      {/each}
    </ol>
    <p class="path">{path}</p>
    <div class="place-actions">
      <button onclick={() => run(() => wb.invoke('reveal_in_folder', { path }))}>{t('Mostrar en la carpeta')}</button>
      <button onclick={() => run(() => navigator.clipboard.writeText(path))}>{t('Copiar ruta')}</button>
    </div>
  {:else if tab?.doc.link}
    {const { link } = $derived(tab.doc)}
    <p class="path">{link}</p>
    <div class="place-actions">
      <button onclick={() => run(() => wb.invoke('open_external', { url: link }))}>{t('Abrir en el navegador')}</button>
      <button onclick={() => run(() => navigator.clipboard.writeText(link))}>{t('Copiar enlace')}</button>
    </div>
  {:else if tab}
    <p>{t('Este documento aún no está guardado.')}</p>
    <div class="place-actions"><button onclick={() => { const saved = tab; run(() => wb.saveAs(saved)); }}>{t('Guardar…')}</button></div>
  {/if}
</div>
