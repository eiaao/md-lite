<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  import { iconOf, kindOfName } from '../lib/fileTypes.js';
  import { startDrag } from '../lib/drag.js';
  const wb = getContext('wb');
  const list = $derived(wb.recent.files.slice(0, 5));
  // A name shared by two recent files also shows its folder.
  const rows = $derived(list.map((path, i, all) => {
    const parts = path.split(/[\\/]/);
    const name = parts[parts.length - 1];
    const duplicate = all.filter((other) => other.split(/[\\/]/).pop() === name).length > 1;
    return { path, name, folder: duplicate ? (parts[parts.length - 2] ?? '') : null };
  }));
</script>

<div id="recent-block" hidden={!list.length}>
  <div class="section-label with-icon"><Icon name="clock" /><span>{t('RECIENTES')}</span></div>
  <div id="recent">
    {#each rows as row (row.path)}
      <button class="recent-row" title={row.path} onpointerdown={(event) => startDrag(event, wb, { path: row.path, title: row.name })} onclick={() => wb.act(wb.openPath(row.path))}>
        <Icon name={iconOf(kindOfName(row.path) ?? 'text')} size={13} /><span class="name">{row.name}</span>
        {#if row.folder !== null}<span class="folder">{row.folder}</span>{/if}
      </button>
    {/each}
  </div>
</div>
