<script>
  import { getContext } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  import { startDrag } from '../lib/drag.js';
  let { openFolder } = $props();
  const wb = getContext('wb');
  // Top-level folders start open; "!path" remembers one the user closed.
  const expanded = new SvelteSet();
  let lastPath = null;
  $effect(() => { if (wb.workspace !== lastPath) { lastPath = wb.workspace; expanded.clear(); } });

  const rows = $derived.by(() => {
    const result = [];
    const walk = (nodes, depth) => {
      for (const node of nodes) {
        if (node.dir) {
          const open = expanded.has(node.path) || (depth === 0 && !expanded.has('!' + node.path));
          result.push({ node, depth, open });
          if (open) walk(node.children, depth + 1);
        } else {
          result.push({ node, depth });
        }
      }
    };
    walk(wb.workspaceTree, 0);
    return result;
  });

  function toggle({ node, depth, open }) {
    if (open) { expanded.delete(node.path); if (depth === 0) expanded.add('!' + node.path); }
    else { expanded.add(node.path); expanded.delete('!' + node.path); }
  }
  const name = $derived(wb.workspace?.split(/[\\/]/).filter(Boolean).pop());
</script>

<div id="workspace">
  {#if !wb.workspace}
    <button class="doc-row" id="open-folder" title="{t('Abrir carpeta de trabajo')} · Ctrl+Shift+O" onclick={openFolder}>
      <Icon name="folder" /><span>{t('Abrir carpeta de trabajo')}</span><kbd>Ctrl+Shift+O</kbd>
    </button>
  {:else}
    <div id="workspace-head" title={wb.workspace}>
      <span class="section-label with-icon"><Icon name="folder" /><span id="workspace-name">{name}</span></span>
      <button class="icon-button tiny" id="workspace-refresh" title={t('Actualizar carpeta')} aria-label={t('Actualizar carpeta')} onclick={() => wb.act(wb.refreshWorkspace())}><Icon name="refresh" /></button>
      <button class="icon-button tiny" id="workspace-close" title={t('Cerrar carpeta')} aria-label={t('Cerrar carpeta')} onclick={() => wb.act(wb.setWorkspace(null))}><Icon name="close" /></button>
    </div>
    <div id="workspace-tree">
      {#each rows as row (row.node.path)}
        {#if row.node.dir}
          <button class="tree-row folder" style:--depth={row.depth} onclick={() => toggle(row)}>
            <span class="chevron" class:closed={!row.open}><Icon name="chevron" size={10} /></span><Icon name="folder" size={13} /><span class="name">{row.node.name}</span>
          </button>
        {:else}
          <button class="tree-row file" class:active={wb.doc?.path === row.node.path} onpointerdown={(event) => startDrag(event, wb, { path: row.node.path, title: row.node.name })} style:--depth={row.depth} title={row.node.path}
            onclick={(event) => wb.act(wb.openPath(row.node.path, { newTab: event.ctrlKey || event.metaKey }))}>
            <span class="chevron" hidden></span><Icon name="file" size={13} /><span class="name">{row.node.name.replace(/\.(md|markdown|mdown|mkd)$/i, '')}</span>
          </button>
        {/if}
      {:else}
        <p class="empty">{t('Sin archivos Markdown')}</p>
      {/each}
    </div>
  {/if}
</div>
