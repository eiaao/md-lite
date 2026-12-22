<script>
  // What the last script run from this tab printed.
  import { getContext, tick } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  let { tab } = $props();
  const wb = getContext('wb');
  const run = $derived(tab.run);
  let output = $state();
  /** The newest lines stay in view until the reader scrolls up. */
  let atEnd = true;
  const ending = $derived(run.running ? '' : run.stopped ? t('detenido') : run.status === 0 ? t('terminó') : t('salió con %d', run.status ?? '?'));

  $effect(() => { void run.output; if (atEnd) tick().then(() => { if (output) output.scrollTop = output.scrollHeight; }); });
</script>

<section class="p-run" aria-label={run.title}>
  <header>
    <span class="run-state" class:running={run.running} class:failed={!run.running && run.status !== 0}></span>
    <strong>{run.title}</strong><span class="run-ending">{ending}</span>
    <span class="spacer"></span>
    {#if run.running}<button class="run-stop" onclick={() => wb.act(wb.stopRun(run))}>{t('Detener')}</button>{/if}
    <button class="icon-button tiny" title={t('Copiar la salida')} aria-label={t('Copiar la salida')} onclick={() => wb.act(navigator.clipboard.writeText(run.output))}><Icon name="copy" size={13} /></button>
    <button class="icon-button tiny" title={t('Abrir en Terminal')} aria-label={t('Abrir en Terminal')} onclick={() => wb.act(wb.openTerminal(wb.folderOf(tab.doc)))}><Icon name="terminal" size={13} /></button>
    <button class="icon-button tiny run-close" title={t('Cerrar')} aria-label={t('Cerrar')} onclick={() => wb.act(wb.endRun(tab))}><Icon name="close" size={12} /></button>
  </header>
  <pre bind:this={output} onscroll={() => { atEnd = output.scrollTop + output.clientHeight >= output.scrollHeight - 20; }}>{run.output || (run.running ? '' : t('Sin salida.'))}</pre>
</section>
