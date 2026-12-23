<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  import Picker from './Picker.svelte';
  import { fileName, iconOf, kindOfName } from '../lib/fileTypes.js';
  import { fold } from '../lib/folder.svelte.js';
  import { merged } from '../lib/merged.js';
  const wb = getContext('wb');
  let query = $state('');
  let selected = $state(0);
  /** What was found, and for which words. */
  let found = $state.raw({ words: '', hits: [] });
  const words = $derived(query.trim());
  const enough = $derived(words.length >= 2);
  const items = $derived(enough ? found.hits : []);

  const search = merged(async () => {
    const wanted = words;
    const hits = await wb.invoke('search_files', { files: wb.folder?.texts ?? [], query: wanted });
    found = { words: wanted, hits };
    selected = 0;
  });
  $effect(() => {
    if (!enough || words === found.words) return;
    const timer = setTimeout(() => wb.act(search()), 180);
    return () => clearTimeout(timer);
  });

  /** The line in three parts, the middle one being what was looked for. */
  function parts(text) {
    const wanted = fold(found.words);
    for (let at = 0; at < text.length; at++) {
      const end = at + found.words.length;
      if (fold(text.slice(at, end)) === wanted) return [text.slice(0, at), text.slice(at, end), text.slice(end)];
    }
    return [text, '', ''];
  }

  const empty = $derived(!wb.folder ? t('Abre una carpeta de trabajo para buscar en todos sus archivos.')
    : !enough ? t('Escribe al menos dos letras.') : found.words === words ? t('Nada coincide.') : t('Buscando…'));
</script>

{#snippet row(hit)}
  {const [before, match, after] = $derived(parts(hit.text))}
  <span class="picker-text" title={hit.path}>
    <span class="hit-file"><Icon name={iconOf(kindOfName(hit.path) ?? 'text')} size={12} />{fileName(hit.path)}<span class="where">:{hit.line + 1}</span></span>
    <span class="hit-line">{before}<b>{match}</b>{after}</span>
  </span>
{/snippet}

<Picker name="text" icon="search" placeholder={t('Buscar en la carpeta')} bind:query bind:selected {items} key={(hit) => `${hit.path}\n${hit.line}`} {row} {empty}
  foot={t('%d resultados', items.length)} pick={(hit, event) => wb.act(wb.openPath(hit.path, { line: hit.line, newTab: event.ctrlKey || event.metaKey }))} />
