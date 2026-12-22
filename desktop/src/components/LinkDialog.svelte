<script>
  import { getContext, onMount } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import { linkIn } from '../lib/web.js';
  let { onclose } = $props();
  const wb = getContext('wb');
  let dialog = $state(), input = $state();
  let address = $state('');
  let wrong = $state(false);

  onMount(async () => {
    dialog.showModal();
    // Only a suggestion: with nothing readable on the clipboard the box starts empty.
    const link = linkIn(await navigator.clipboard.readText().catch(() => ''));
    if (!link || address || !dialog?.open) return;
    address = link;
    setTimeout(() => input?.select());
  });

  function open(event) {
    event.preventDefault();
    const text = address.trim();
    const link = linkIn(text.includes('://') ? text : `https://${text}`);
    wrong = !link;
    if (wrong) return;
    dialog.close();
    wb.act(wb.openLink(link));
  }
</script>

<dialog id="link-dialog" bind:this={dialog} {onclose}>
  <form onsubmit={open}>
    <h2>{t('Abrir enlace')}</h2>
    <p class="muted">{t('Un archivo Markdown o de texto en la web, un README de GitHub o un gist.')}</p>
    <input id="link-address" type="text" spellcheck="false" placeholder="https://github.com/owner/repo" aria-label={t('Abrir enlace')} bind:this={input} bind:value={address} oninput={() => { wrong = false; }}>
    {#if wrong}<p class="wrong" role="alert">{t('Escribe un enlace que empiece con https://')}</p>{/if}
    <div class="dialog-foot">
      <span class="spacer"></span>
      <button type="button" onclick={() => dialog.close()}>{t('Cancelar')}</button>
      <button class="default" id="link-open">{t('Abrir')}</button>
    </div>
  </form>
</dialog>
