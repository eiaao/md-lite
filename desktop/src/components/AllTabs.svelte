<script>
  import { getContext, onMount } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  import Picker from './Picker.svelte';
  import { iconOf, kindOfName } from '../lib/fileTypes.js';
  import { folderName, parentOf } from '../lib/folder.svelte.js';
  import { rank } from '../lib/fuzzy.js';
  import { titleOf } from '../lib/workbench.svelte.js';
  const wb = getContext('wb');
  let query = $state('');
  /** As the other windows last reported them; whether something is unsaved there is not known. */
  let others = $state.raw([]);

  onMount(() => wb.act((async () => {
    others = (await wb.invoke('other_windows', { windowLabel: wb.windowLabel })).flatMap(({ windowLabel, snapshot }) => snapshot.panes.flatMap((pane) => pane.tabs.map((ref) => ({
      id: ref.tabId, windowLabel, doc: { path: ref.path, link: ref.link, origin: ref.origin, kind: (ref.path && kindOfName(ref.path)) ?? (ref.path ? 'text' : 'markdown') }, group: t('Otras ventanas'),
    }))));
  })()));

  const own = $derived(wb.panes.flatMap((pane, i) => pane.tabs.map((tab) => ({
    id: tab.tabId, tab, doc: tab.doc, group: wb.panes.length === 1 ? t('Esta ventana') : i ? t('Panel derecho') : t('Panel izquierdo'),
  }))));
  const all = $derived([...own, ...others]);
  const where = ({ doc }) => (doc.path ? parentOf(doc.path) : doc.link ? doc.link : doc.origin === 'blank' ? t('Pestaña vacía') : t('Nota sin guardar'));
  const items = $derived(rank(query, all, ({ doc }) => titleOf(doc), where));
  const grouped = $derived(!query.trim() && new Set(all.map(({ group }) => group)).size > 1);
  // The list begins at the tab in front.
  let selected = $state(wb.tabs.indexOf(wb.tab));

  function go({ tab, id, windowLabel }) {
    if (tab) wb.select(tab); else wb.act(wb.invoke('focus_window', { windowLabel, tabId: id }));
  }

  function close(event, { tab, id, windowLabel }) {
    event.stopPropagation();
    if (tab) { wb.act(wb.closeTab(tab)); return; }
    others = others.filter((other) => other.id !== id);
    wb.act(wb.invoke('close_tab_in', { windowLabel, tabId: id }));
  }
</script>

{#snippet row(entry)}
  <Icon name={iconOf(entry.doc.kind)} size={15} />
  <span class="picker-text" title={entry.doc.path}>
    <span class="name" class:current={entry.tab === wb.tab}>{titleOf(entry.doc)}{#if entry.doc.path}<span class="where"> {folderName(parentOf(entry.doc.path))}</span>{/if}</span>
    <span class="where">{where(entry)}</span>
  </span>
  {#if entry.doc.dirty}<span class="tab-dot" title={t('Cambios sin guardar')}></span>{/if}
  <button class="picker-close" title={t('Cerrar pestaña')} aria-label={t('Cerrar pestaña')} onclick={(event) => close(event, entry)}><Icon name="close" size={11} /></button>
{/snippet}

<Picker name="tabs" icon="list" placeholder={t('Buscar en las pestañas abiertas')} bind:query bind:selected {items} key={({ id }) => id} group={grouped ? ({ group }) => group : undefined} {row}
  empty={t('Nada coincide.')} note={t('%d pestañas', items.length)} pick={go} />
