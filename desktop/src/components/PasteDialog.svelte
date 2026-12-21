<script>
  import { t } from '../i18n.svelte.js';
  let { dialog = $bindable(), text = $bindable(''), onread } = $props();
  let area = $state();
  export function focus() { area.focus(); }
</script>

<dialog id="paste" bind:this={dialog} onclose={() => { if (dialog.returnValue === 'read' && text.trim()) onread(text); }}>
  <form method="dialog">
    <h2>{t('Pegar Markdown')}</h2>
    <p class="muted">{t('Pega o escribe tu Markdown aquí.')}</p>
    <textarea id="paste-text" spellcheck="false" bind:this={area} bind:value={text}></textarea>
    <div class="dialog-foot">
      <button value="cancel">{t('Cancelar')}</button>
      <span class="spacer"></span>
      <button value="read" class="default" id="paste-read">{t('Vista de lectura')}</button>
    </div>
  </form>
</dialog>
