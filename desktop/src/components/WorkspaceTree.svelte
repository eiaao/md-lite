<script>
  import { getContext } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  import PopMenu from './PopMenu.svelte';
  import VirtualList from './VirtualList.svelte';
  import { startDrag } from '../lib/drag.js';
  import { openMenu } from '../lib/contextMenu.svelte.js';
  import { folderName, generatedFolders, gitLabels, searchFiles } from '../lib/folder.svelte.js';
  import { iconOf, kindOfName } from '../lib/fileTypes.js';
  let { openFolder } = $props();
  const wb = getContext('wb');
  // Keyed by folder in Sidebar.svelte.
  const { folder } = wb;
  const prefs = $derived(wb.prefs.values);
  const filtered = $derived(prefs.allFiles || prefs.showHidden);
  /** Folders the user opened (true) or closed (false). */
  const chosen = new SvelteMap();
  let query = $state('');
  let width = $state(0);

  const rows = $derived.by(() => {
    const result = [];
    const current = wb.doc?.path ?? '';
    const walk = (nodes, depth) => {
      for (const node of nodes) {
        const open = !!node.children && (chosen.get(node.path)
          ?? ((depth === 0 && !generatedFolders.includes(node.name)) || /^[\\/]/.test(current.startsWith(node.path) ? current.slice(node.path.length) : '')));
        result.push({ node, depth, open });
        if (open) walk(node.children, depth + 1);
      }
    };
    walk(folder.tree, 0);
    return result;
  });
  // Every open level shares a quarter of the row, so names deep down stay readable.
  const indent = $derived(Math.min(14, width / (4 * Math.max(1, rows.reduce((most, row) => Math.max(most, row.depth), 0)))));
  const searching = $derived(query.trim() !== '');
  const matches = $derived(searching ? searchFiles(query, folder.tree) : []);

  function open(node, event) {
    if (node.open === 'reader') wb.act(wb.openPath(node.path, { newTab: event.ctrlKey || event.metaKey }));
    else if (node.open === 'system') wb.act(wb.invoke('open_with_system', { path: node.path }));
    else wb.act(wb.invoke('reveal_in_folder', { path: node.path }));
  }

  function hint(node, git) {
    const action = { reader: t('Ctrl+clic para abrir en una pestaña nueva'), system: t('Abrir con la aplicación predeterminada'), reveal: t('Mostrar en la carpeta') }[node.open];
    return `${node.path}${git ? ` · ${t(gitLabels[git][1])}` : ''}\n${action}`;
  }

  function searchKey(event) {
    if (event.key === 'Enter' && !event.isComposing && matches.length) open(matches[0].node, event);
    else if (event.key === 'Escape') query = '';
  }

  // The answer to a filter the user just changed, in every window.
  const filter = (patch) => wb.act(wb.prefs.update(patch));
  let lastFilter = `${wb.prefs.values.allFiles} ${wb.prefs.values.showHidden}`;
  $effect(() => {
    const now = `${prefs.allFiles} ${prefs.showHidden}`;
    if (now === lastFilter) return;
    lastFilter = now;
    if (folder) wb.act(wb.refreshWorkspace());
  });
</script>

{#snippet file({ node, folder: inside, depth = 0 })}
  {const kind = $derived(kindOfName(node.path))}
  {const git = $derived(folder.git?.stateOf(folder.relative(node.path)))}
  <button class="tree-row file" class:active={wb.doc?.path === node.path} data-git={git} style:--inset="{depth * indent}px" title={hint(node, git)}
    onpointerdown={(event) => { if (node.open === 'reader') startDrag(event, wb, { path: node.path, title: node.name }); }}
    oncontextmenu={(event) => openMenu(event, node.open === 'reader' ? { path: node.path } : { node })}
    onclick={(event) => open(node, event)}>
    {#if inside === undefined}<span class="chevron" hidden></span>{/if}
    <Icon name={kind ? iconOf(kind) : node.open === 'reader' ? 'text' : 'file'} size={13} />
    {#if inside === undefined}
      <span class="name">{kind === 'markdown' ? node.name.replace(/\.[^.]+$/, '') : node.name}</span>
    {:else}
      <span class="found"><span class="name">{node.name}</span>{#if inside}<span class="folder">{inside}</span>{/if}</span>
    {/if}
    {#if wb.recent.favorites.includes(node.path)}<span class="star"><Icon name="starFilled" size={10} /></span>{/if}
    {#if git && gitLabels[git][0]}<span class="git-letter" aria-label={t(gitLabels[git][1])}>{gitLabels[git][0]}</span>{/if}
  </button>
{/snippet}

{#snippet item({ node, depth, open })}
  {#if node.children}
    {const path = $derived(folder.relative(node.path))}
    {const git = $derived(folder.git?.stateOf(path))}
    {const changed = $derived(folder.git?.containsChanges(path))}
    <button class="tree-row folder" data-git={git} style:--inset="{depth * indent}px" aria-expanded={open} title={git ? t(gitLabels[git][1]) : changed ? t('Contiene cambios') : null} oncontextmenu={(event) => openMenu(event, { folder: node.path })} onclick={() => chosen.set(node.path, !open)}>
      <span class="chevron" class:closed={!open} hidden={!node.children.length}><Icon name="chevron" size={10} /></span><Icon name="folder" size={13} /><span class="name">{node.name}</span>
      {#if changed}<span class="git-dot" role="img" aria-label={t('Contiene cambios')}></span>{/if}
    </button>
  {:else}
    {@render file({ node, depth })}
  {/if}
{/snippet}

<div id="workspace" bind:clientWidth={width}>
  {#if !folder}
    <button class="doc-row" id="open-folder" title="{t('Abrir carpeta de trabajo')} · Ctrl+Shift+O" onclick={openFolder}>
      <Icon name="folder" /><span class="name">{t('Abrir carpeta de trabajo')}</span><kbd>Ctrl+Shift+O</kbd>
    </button>
  {:else}
    <div class="search-box">
      <Icon name="search" size={12} />
      <input id="file-search" type="text" spellcheck="false" placeholder={t('Buscar archivos o rutas…')} aria-label={t('Buscar archivos o rutas…')} bind:value={query} onkeydown={searchKey}>
      {#if query}<button id="file-search-clear" class="icon-button tiny" title={t('Limpiar búsqueda')} aria-label={t('Limpiar búsqueda')} onclick={() => { query = ''; }}><Icon name="close" size={11} /></button>{/if}
    </div>
    <div id="workspace-head" role="presentation" title={folder.path} oncontextmenu={(event) => openMenu(event, { folder: folder.path, root: true })}>
      <span class="section-label with-icon"><Icon name="folder" /><span id="workspace-name">{folderName(folder.path)}</span></span>
      <PopMenu id="workspace-filter" icon="filter" label={t('Filtrar archivos')} active={filtered}>
        <button role="menuitemradio" aria-checked={!prefs.allFiles} onclick={() => filter({ allFiles: false })}><span>{t('Archivos compatibles')}</span></button>
        <button role="menuitemradio" aria-checked={prefs.allFiles} onclick={() => filter({ allFiles: true })}><span>{t('Todos los archivos')}</span></button>
        <hr>
        <button role="menuitemcheckbox" aria-checked={prefs.showHidden} onclick={() => filter({ showHidden: !prefs.showHidden })}><span>{t('Mostrar archivos ocultos')}</span></button>
      </PopMenu>
      <button class="icon-button tiny" id="workspace-refresh" title="" data-tip={t('Actualizar carpeta')} aria-label={t('Actualizar carpeta')} onclick={() => wb.act(wb.refreshWorkspace())}><Icon name="refresh" size={13} /></button>
      <button class="icon-button tiny" id="workspace-close" title="" data-tip={t('Cerrar carpeta')} aria-label={t('Cerrar carpeta')} onclick={() => wb.act(wb.closeFolder())}><Icon name="close" size={13} /></button>
    </div>
    <!-- Kept while searching: it comes back with its open folders and place. -->
    <div class="tree-area">
      <VirtualList id="workspace-tree" inert={searching} items={rows} height={28} key={(row) => row.node.path} row={item}>
        {#snippet empty()}{#if !folder.scanning}<p class="empty">{t('No hay archivos visibles.')}</p>{/if}{/snippet}
      </VirtualList>
      {#if searching}
        {#key query}
          <VirtualList id="file-matches" items={matches} height={40} key={(match) => match.node.path} row={file}>
            {#snippet empty()}{#if !folder.scanning}<p class="empty">{t('Nada coincide.')}</p>{/if}{/snippet}
          </VirtualList>
        {/key}
      {/if}
    </div>
  {/if}
</div>
