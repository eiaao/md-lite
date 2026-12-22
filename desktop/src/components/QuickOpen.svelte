<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  import Picker from './Picker.svelte';
  import { fileName, iconOf, kindOfName } from '../lib/fileTypes.js';
  import { parentOf } from '../lib/folder.svelte.js';
  import { rank } from '../lib/fuzzy.js';
  const wb = getContext('wb');
  let query = $state('');
  const all = $derived([...new Set([...wb.recent.files, ...wb.recent.favorites, ...(wb.folder?.files ?? [])])]);
  const place = (path) => (wb.folder?.contains(path) ? parentOf(wb.folder.relative(path)) : parentOf(path));
  const items = $derived(rank(query, all, fileName, place).slice(0, query.trim() ? 40 : 12));
  const empty = $derived(wb.folder ? t('Nada coincide.') : t('Abre una carpeta de trabajo para buscar en todos sus archivos.'));
</script>

{#snippet row(path)}
  <Icon name={iconOf(kindOfName(path) ?? 'text')} size={15} />
  <span class="picker-text" title={path}><span class="name">{fileName(path)}</span><span class="where">{place(path)}</span></span>
{/snippet}

<Picker name="files" icon="search" placeholder={t('Abrir rápido: escribe parte del nombre')} bind:query {items} key={(path) => path} {row} {empty}
  pick={(path, event) => wb.act(wb.openPath(path, { newTab: event.ctrlKey || event.metaKey }))} />
