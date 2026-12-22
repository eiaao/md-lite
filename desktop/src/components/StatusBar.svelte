<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  import { isProse, labelOf } from '../lib/fileTypes.js';
  const wb = getContext('wb');
  const view = getContext('view');
  const doc = $derived(wb.doc);
  const words = $derived((doc?.text.match(/\S+/g) || []).length);
  const lines = $derived(doc?.text ? doc.text.split('\n').length : 0);
  const saveState = $derived.by(() => {
    if (!doc) return '';
    if (doc.conflict) return t('El archivo cambió en el disco mientras lo editabas.');
    if (doc.dirty) return doc.path ? t('Guardando…') : t('Sin guardar · Ctrl+S');
    if (doc.path && doc.savedAt) return '✓ ' + t('Guardado');
    return '';
  });
  const modeLabel = $derived({ read: t('LECTURA'), edit: t('EDITOR'), source: t('CÓDIGO FUENTE'), split: t('DIVIDIDA') }[wb.tab?.mode]);
</script>

<footer id="status">
  <span class="muted"><Icon name="text" /></span>
  {#if isProse(doc?.kind ?? 'markdown')}
    <span id="stat-words">{words} {t('palabras')}</span><span>·</span><span id="stat-minutes">{Math.max(1, Math.ceil(words / 220))} {t('min de lectura')}</span><span>·</span>
  {:else}
    <span id="stat-lines">{lines} {t('líneas')}</span><span>·</span><span id="stat-kind">{labelOf(doc.kind)}</span><span>·</span>
  {/if}
  <span id="stat-progress">{Math.round(view.progress * 100)}%</span>
  <span class="spacer"></span>
  <span id="save-state">{saveState}</span>
  <span class="accent-dot"></span>
  <span id="mode-label">{modeLabel}</span>
  <span>UTF-8</span>
</footer>
