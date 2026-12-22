<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  import { iconOf, kindOfName } from '../lib/fileTypes.js';
  import { startDrag } from '../lib/drag.js';
  import { openMenu } from '../lib/contextMenu.svelte.js';
  const wb = getContext('wb');
  const list = $derived(wb.recent.files);
  const open = $derived(wb.prefs.values.recentOpen);
  // A name shared by two recent files also shows its folder.
  const rows = $derived(list.map((path, i, all) => {
    const parts = path.split(/[\\/]/);
    const name = parts[parts.length - 1];
    const duplicate = all.filter((other) => other.split(/[\\/]/).pop() === name).length > 1;
    return { path, name, folder: duplicate ? (parts[parts.length - 2] ?? '') : null };
  }));
</script>

{#if list.length}
  <div id="recent-block" class="sidebar-block">
    <div class="disclosure-line">
    <button class="disclosure" aria-expanded={open} title={t(open ? 'Expandido' : 'Contraído')} onclick={() => wb.act(wb.prefs.update({ recentOpen: !open }))}>
      <span class="chevron" class:closed={!open}><Icon name="chevron" size={10} /></span><Icon name="clock" size={13} /><span class="name">{t('RECIENTES')}</span><span class="count">{list.length}</span>
    </button>
    {#if open}<button id="recent-clear" class="icon-button tiny" title={t('Vaciar la lista de recientes')} aria-label={t('Vaciar la lista de recientes')} onclick={() => wb.act(wb.invoke('clear_recent_files'))}><Icon name="close" size={11} /></button>{/if}
    </div>
    {#if open}
      <div id="recent" class="block-list">
        {#each rows as row (row.path)}
          <button class="recent-row" title={row.path} onpointerdown={(event) => startDrag(event, wb, { path: row.path, title: row.name })} oncontextmenu={(event) => openMenu(event, { path: row.path, recent: true })} onclick={() => wb.act(wb.openPath(row.path))}>
            <Icon name={iconOf(kindOfName(row.path) ?? 'text')} size={13} /><span class="name">{row.name}</span>
            {#if row.folder !== null}<span class="folder">{row.folder}</span>{/if}
          </button>
        {/each}
      </div>
    {/if}
  </div>
{/if}
