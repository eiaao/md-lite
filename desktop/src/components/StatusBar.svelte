<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  import { isProse, labelOf } from '../lib/fileTypes.js';
  const pane = getContext('pane');
  const view = getContext('view');
  const doc = $derived(pane.selected?.doc);
  const words = $derived((doc?.text.match(/\S+/g) || []).length);
  const lines = $derived(doc?.text ? doc.text.split('\n').length : 0);
  const saveState = $derived.by(() => {
    if (!doc) return '';
    if (doc.conflict) return t('El archivo cambió en el disco mientras lo editabas.');
    if (doc.dirty) return doc.path ? t('Guardando…') : t('Sin guardar · Ctrl+S');
    if (doc.path && doc.savedAt) return '✓ ' + t('Guardado');
    return '';
  });
  const modeLabel = $derived({ read: t('LECTURA'), edit: t('EDITOR'), source: t('CÓDIGO FUENTE'), split: t('DIVIDIDA') }[pane.selected?.mode]);
</script>

<footer class="p-status">
  <span class="muted"><Icon name="text" /></span>
  {#if isProse(doc?.kind ?? 'markdown')}
    <span class="p-stat-words">{words} {t('palabras')}</span><span>·</span><span class="p-stat-minutes">{Math.max(1, Math.ceil(words / 220))} {t('min de lectura')}</span><span>·</span>
  {:else}
    <span class="p-stat-lines">{lines} {t('líneas')}</span><span>·</span><span class="p-stat-kind">{labelOf(doc.kind)}</span><span>·</span>
  {/if}
  <span class="p-stat-progress">{Math.round(view.progress * 100)}%</span>
  <span class="spacer"></span>
  <span class="p-save-state">{saveState}</span>
  <span class="accent-dot"></span>
  <span class="p-mode-label">{modeLabel}</span>
  <span>UTF-8</span>
</footer>
