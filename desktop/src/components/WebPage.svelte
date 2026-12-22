<script>
  // Over a document from the web until its text is here, or when it could not be read.
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import { webError } from '../lib/web.js';
  import Icon from './Icon.svelte';
  let { doc } = $props();
  const wb = getContext('wb');
  const error = $derived(doc.page?.error);
</script>

<section class="p-empty p-web">
  <div class="empty-page">
    <div class="web-state" role="status">
      <Icon name="globe" size={32} />
      <strong>{error ? `${t('No se pudo abrir')} ${new URL(doc.link).host}` : t('Leyendo %s…', new URL(doc.link).host)}</strong>
      {#if error}<span>{webError(error)}</span>{/if}
      <span class="where">{doc.link}</span>
      {#if error}
        <div class="place-actions">
          <button class="p-retry" onclick={() => doc.load()}>{t('Reintentar')}</button>
          <button onclick={() => wb.act(wb.invoke('open_external', { url: doc.link }))}>{t('Abrir en el navegador')}</button>
        </div>
      {/if}
    </div>
  </div>
</section>
