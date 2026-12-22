<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  import { fileName, kindOfName } from '../lib/fileTypes.js';
  import { startDrag } from '../lib/drag.js';
  import { openMenu } from '../lib/contextMenu.svelte.js';
  const wb = getContext('wb');
  const name = (path) => (kindOfName(path) === 'markdown' ? fileName(path).replace(/\.[^.]+$/, '') : fileName(path));
</script>

{#if wb.recent.favorites.length}
  <div id="favorites-block" class="sidebar-block">
    <span class="section-label with-icon"><Icon name="star" />{t('FAVORITOS')}</span>
    <div id="favorites" class="block-list">
      {#each wb.recent.favorites as path (path)}
        <button class="recent-row" class:active={wb.doc?.path === path} title={path} onpointerdown={(event) => startDrag(event, wb, { path, title: fileName(path) })}
          oncontextmenu={(event) => openMenu(event, { path })} onclick={(event) => wb.act(wb.openPath(path, { newTab: event.ctrlKey || event.metaKey }))}>
          <span class="star"><Icon name="starFilled" size={12} /></span><span class="name">{name(path)}</span>
        </button>
      {/each}
    </div>
  </div>
{/if}
