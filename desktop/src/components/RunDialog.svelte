<script>
  // Before anything runs: all of what will, and where. The safe answer has the focus.
  import { getContext, onMount, untrack } from 'svelte';
  import { t } from '../i18n.svelte.js';
  const wb = getContext('wb');
  const { title, folder, text, answer } = untrack(() => wb.confirmation);
  let dialog = $state();
  onMount(() => dialog.showModal());
</script>

<dialog id="run-dialog" bind:this={dialog} onclose={() => answer(dialog.returnValue === 'run')}>
  <form method="dialog">
    <h2>{t('¿Ejecutar %s?', title)}</h2>
    <p class="muted">{t('Se ejecuta con tu usuario en')} <strong>{folder ?? t('tu carpeta personal')}</strong></p>
    <pre>{text}</pre>
    <div class="dialog-foot">
      <span class="spacer"></span>
      <!-- svelte-ignore a11y_autofocus -->
      <button value="cancel" autofocus>{t('Cancelar')}</button>
      <button value="run" class="default" id="run-confirm">{t('Ejecutar')}</button>
    </div>
  </form>
</dialog>
