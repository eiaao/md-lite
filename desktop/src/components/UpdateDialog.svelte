<script>
  import { getContext, onMount } from 'svelte';
  import { t } from '../i18n.svelte.js';
  const wb = getContext('wb');
  const { updates } = wb;
  const phase = $derived(updates.phase);
  let dialog = $state();
  onMount(() => dialog.showModal());

  const title = $derived({
    checking: t('Buscando actualizaciones…'), current: t('DocDazi está al día'), none: t('Todavía no hay versiones publicadas'), failed: t('No se pudo actualizar'),
    available: t('DocDazi %s está disponible', phase.version), downloading: t('Descargando DocDazi %s…', phase.version), ready: t('DocDazi %s está listo', phase.version),
  }[phase.name]);
  const detail = $derived({
    checking: t('Tienes la versión %s.', updates.current), none: t('Tienes la versión %s.', updates.current), current: t('Tienes la versión más reciente (%s).', updates.current), failed: phase.message,
    available: t('Tienes la versión %s. Descarga la nueva desde GitHub.', updates.current), downloading: t('Puedes seguir trabajando; se descarga en segundo plano.'),
    ready: t('Reinicia ahora para usarla, o se instalará cuando salgas de DocDazi. Tus documentos se vuelven a abrir.'),
  }[phase.name]);

  function download() {
    dialog.close();
    wb.act(wb.invoke('open_external', { url: phase.page }));
  }
  function changelog() {
    dialog.close();
    wb.showChangelog();
  }
</script>

<dialog id="update-dialog" data-phase={phase.name} bind:this={dialog} onclose={() => { updates.open = false; }}>
  <form method="dialog">
    <h2>{title}</h2>
    <p class="muted">{detail}</p>
    {#if phase.name === 'checking'}<progress></progress>{:else if phase.name === 'downloading'}<progress value={phase.fraction}></progress>{/if}
    <div class="dialog-foot">
      <span class="spacer"></span>
      {#if phase.name === 'ready'}
        <button>{t('Más tarde')}</button>
        <button type="button" class="default" id="update-install" onclick={() => wb.act(updates.install())}>{t('Reiniciar y actualizar')}</button>
      {:else if phase.name === 'available'}
        <button>{t('Más tarde')}</button>
        <button type="button" class="default" id="update-download" onclick={download}>{t('Descargar')}</button>
      {:else if phase.name === 'failed'}
        <button type="button" onclick={download}>{t('Abrir la página de descarga')}</button>
        <button type="button" class="default" onclick={() => wb.act(updates.checkNow())}>{t('Reintentar')}</button>
      {:else if phase.name === 'current' || phase.name === 'none'}
        <button type="button" onclick={changelog}>{t('Novedades')}</button>
        <button class="default">{t('Cerrar')}</button>
      {:else}
        <button>{t('Ocultar')}</button>
      {/if}
    </div>
  </form>
</dialog>
