<script>
  // The documents that link to the one in front (macOS BacklinksSection).
  import { getContext, untrack } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  import { fileName, kindOfName } from '../lib/fileTypes.js';
  import { merged } from '../lib/merged.js';
  const wb = getContext('wb');
  /** What was found, and for which document. */
  let found = $state.raw({ path: null, hits: [] });
  const path = $derived(wb.doc?.kind === 'markdown' ? wb.doc.path : null);
  const hits = $derived(found.path === path ? found.hits : []);
  const open = $derived(wb.prefs.values.mentionsOpen);

  const refresh = merged(async () => {
    const wanted = path;
    if (!wanted) return;
    const files = (wb.folder?.files ?? []).filter((file) => kindOfName(file) === 'markdown');
    found = { path: wanted, hits: await wb.invoke('find_mentions', { path: wanted, files, beside: !wb.folder?.contains(wanted) }) };
  });
  // Other files are what changes the answer: the tree is read again whenever the window comes back.
  $effect(() => { void wb.folder?.files; void wb.returns; if (path) untrack(() => wb.act(refresh())); });
</script>

{#if hits.length}
  <div id="mentions-block" class="sidebar-block">
    <button class="disclosure" aria-expanded={open} title={t(open ? 'Expandido' : 'Contraído')} onclick={() => wb.act(wb.prefs.update({ mentionsOpen: !open }))}>
      <span class="chevron" class:closed={!open}><Icon name="chevron" size={10} /></span><Icon name="mention" size={13} /><span class="name">{t('MENCIONADO EN')}</span><span class="count">{hits.length}</span>
    </button>
    {#if open}
      <div id="mentions" class="block-list">
        {#each hits as hit (`${hit.path}\n${hit.line}`)}
          <button class="mention-row" title={hit.path} onclick={(event) => wb.act(wb.openPath(hit.path, { line: hit.line, newTab: event.ctrlKey || event.metaKey }))}>
            <span class="name">{fileName(hit.path).replace(/\.[^.]+$/, '')}</span><span class="where">{hit.text}</span>
          </button>
        {/each}
      </div>
    {/if}
  </div>
{/if}
