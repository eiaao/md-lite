<script>
  import { getContext, onMount, tick, untrack } from 'svelte';
  import { t, setLanguage, resolveLanguage, currentLanguage } from '../i18n.svelte.js';
  import { accents, widths, SIDEBAR_WIDTH } from '../lib/prefs.svelte.js';
  import { titleOf } from '../lib/workbench.svelte.js';
  import { isDark } from '../lib/view.svelte.js';
  import { dropTargetAt } from '../lib/drop.js';
  import { welcome } from '../welcome.js';
  import Sidebar from './Sidebar.svelte';
  import Pane from './Pane.svelte';
  import ContextMenu from './ContextMenu.svelte';
  import FilePlace from './FilePlace.svelte';
  import QuickOpen from './QuickOpen.svelte';
  import FolderSearch from './FolderSearch.svelte';
  import AllTabs from './AllTabs.svelte';
  import HistoryDialog from './HistoryDialog.svelte';
  import SettingsDialog from './SettingsDialog.svelte';
  import ShortcutsDialog from './ShortcutsDialog.svelte';
  import PasteDialog from './PasteDialog.svelte';
  import Toast from './Toast.svelte';

  const repository = 'eiaao/md-lite';
  const wb = getContext('wb');
  const view = $derived(wb.view);
  let settingsDialog = $state(), shortcutsDialog = $state(), pasteDialog = $state(), paste = $state();
  let pasteText = $state('');
  let columns = $state();
  let windowWidth = $state(0);
  /** The sidebar's width while its edge is dragged. */
  let dragged = $state(null);

  // ------------------------------------------------------------ preferences on screen

  $effect(() => {
    const values = wb.prefs.values;
    const root = document.documentElement;
    root.dataset.theme = isDark(values.theme) ? 'dark' : 'light';
    root.style.setProperty('--accent', accents[values.accent]);
    root.style.setProperty('--font-size', `${values.fontSize}px`);
    root.style.setProperty('--column', widths[values.width]);
    setLanguage(resolveLanguage(values.language));
  });

  // The welcome page follows the language while it is untouched.
  $effect(() => {
    const text = welcome[currentLanguage()];
    untrack(() => {
      for (const tab of wb.tabs) {
        if (tab.doc.origin !== 'welcome' || tab.doc.dirty || tab.doc.text === text) continue;
        tab.doc.text = text;
        wb.textReplaced(tab);
      }
    });
  });

  $effect(() => {
    const doc = wb.doc;
    if (!wb.ready || !doc) return;
    wb.act(wb.invoke('set_title', { windowLabel: wb.windowLabel, title: `${doc.dirty ? '• ' : ''}${titleOf(doc)} — MD Lite` }));
  });

  // ------------------------------------------------------------ actions

  function closeDialogs() { for (const open of document.querySelectorAll('dialog[open]')) open.close(); }

  function showDialog(dialog) {
    closeDialogs();
    dialog.showModal();
  }

  function openPicker(name) {
    if (wb.picker === name) return;
    closeDialogs();
    wb.picker = name;
  }

  async function openDialog() {
    await wb.openPaths(await wb.platform.openDialog());
  }

  async function openFolder() {
    const path = await wb.platform.folderDialog();
    if (path) await wb.openFolder(path);
  }

  async function newNote() {
    wb.newNote();
    await tick();
    view.startNote();
  }

  function openPaste() {
    pasteText = wb.doc.origin === 'pasted' ? wb.doc.text : '';
    showDialog(pasteDialog);
    paste.focus();
  }

  function toggleSidebar() {
    if (wb.focusMode) { wb.focusMode = false; wb.act(wb.prefs.update({ sidebar: true })); }
    else wb.act(wb.prefs.update({ sidebar: !wb.prefs.values.sidebar }));
  }

  function zoom(delta) {
    const size = wb.prefs.values.fontSize;
    wb.act(wb.prefs.update({ fontSize: delta === 0 ? 17 : Math.min(28, Math.max(12, size + delta)) }));
  }

  function newer(a, b) {
    const parse = (v) => v.split('-')[0].split('.').map((n) => Number(n) || 0);
    const x = parse(a), y = parse(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
    return false;
  }

  async function checkForUpdates(userInitiated) {
    let release;
    try {
      const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
      if (!response.ok) throw new Error(String(response.status));
      release = await response.json();
    } catch (error) {
      if (userInitiated) await wb.platform.message(t('No se pudo buscar actualizaciones'), 'MD Lite');
      return;
    }
    await wb.prefs.update({ lastUpdateCheck: Date.now() });
    const latest = String(release.tag_name).replace(/^v/i, '');
    const current = await wb.invoke('app_version');
    if (newer(latest, current)) {
      if (await wb.platform.confirm(t('MD Lite %s está disponible. Tienes la versión %s. ¿Abrir la página de descarga?', latest, current), t('Descargar'), t('Más tarde'))) {
        await wb.invoke('open_external', { url: release.html_url });
      }
    } else if (userInitiated) {
      await wb.platform.message(t('Tienes la versión más reciente (%s).', current), t('MD Lite está al día'));
    }
  }

  /** Moves the shown tab beside the other pane's, or opens the second pane with it. */
  const toSide = (side) => wb.moveTab(wb.tab, { side });

  const actions = {
    openDialog: () => wb.act(openDialog()),
    openFolder: () => wb.act(openFolder()),
    newNote: () => wb.act(newNote()),
    openPaste,
    openPicker,
    openSettings: () => showDialog(settingsDialog),
    toggleSidebar,
    zoom,
    openRecentFolder: (event, path) => wb.act(wb.openFolder(path, { newWindow: event.ctrlKey || event.metaKey })),
  };

  // ------------------------------------------------------------ keyboard

  /** Before anything else: no page reloads, and no input until the window is ready or while it closes. */
  function guard(event) {
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (event.key === 'F5' || (mod && event.shiftKey && key === 'r')) { event.preventDefault(); event.stopPropagation(); return; }
    // A tab being closed or reloaded waits for that too: no Save As, paste or close on it meanwhile.
    if (!wb.ready || wb.frozen || wb.switching || wb.doc?.frozen) { event.preventDefault(); event.stopPropagation(); }
  }

  function keydown(event) {
    if (event.defaultPrevented) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const mode = wb.tab.mode;
    const run = (action) => { event.preventDefault(); action(); };
    if (mod && event.key === 'Tab') return run(() => wb.cycleTab(event.shiftKey ? -1 : 1));
    if (mod && event.key === 'PageDown') return run(() => wb.cycleTab(1));
    if (mod && event.key === 'PageUp') return run(() => wb.cycleTab(-1));
    if (event.key === 'F3') return run(() => view.findNext(event.shiftKey));
    if (!mod) return;
    if (event.altKey) {
      if (key === 'arrowup') return run(() => view.navigateRelative(-1));
      if (key === 'arrowdown') return run(() => view.navigateRelative(1));
      if (key === 'arrowleft') return run(() => toSide('left'));
      if (key === 'arrowright') return run(() => toSide('right'));
      if (key === 'n') return run(() => wb.act(wb.moveToWindow(wb.tab)));
      if (key === 'w') return run(() => wb.closePane(wb.pane));
      if (key === 'p') return run(() => openPicker('files'));
      if (event.shiftKey && key === 'f') return run(() => openPicker('text'));
      const altFormats = { 1: 'heading1', 2: 'heading2', 3: 'heading3', 0: 'paragraph', t: 'table' };
      const code = event.code.replace(/^(Digit|Key)/, '').toLowerCase();
      if (mode === 'read' && altFormats[code]) return run(() => view.format(altFormats[code]));
      return;
    }
    if (event.shiftKey) {
      if (key === 'n') return run(() => wb.act(wb.newWindow()));
      if (event.code === 'Backslash') return run(() => openPicker('tabs'));
      if (key === 's') return run(() => wb.act(wb.saveAs()));
      if (key === 'o') return run(actions.openFolder);
      if (key === 'v') return run(openPaste);
      if (key === 'f') return run(() => { wb.focusMode = !wb.focusMode; });
      if (mode === 'read') {
        const shiftFormats = { x: 'strikethrough', k: 'code', 7: 'bulletList', 9: 'numberedList', l: 'taskList', m: 'codeBlock' };
        const code = event.code.replace(/^(Digit|Key)/, '').toLowerCase();
        if (shiftFormats[code]) return run(() => view.format(shiftFormats[code]));
      }
      return;
    }
    switch (key) {
      case 'o': return run(actions.openDialog);
      case 'n': return run(actions.newNote);
      case 's': return run(() => wb.act(wb.save()));
      case 'r': return run(() => wb.act(wb.reload()));
      case 'q': return run(() => wb.act(wb.invoke('request_quit')));
      case 'e': return run(() => view.toggleEditing());
      case '1': return run(() => view.setMode('read'));
      case '2': return run(() => view.setMode('edit'));
      case '3': return run(() => view.setMode('source'));
      case '4': return run(() => view.setMode('split'));
      case 't': return run(() => wb.newTab());
      case '\\': return run(toggleSidebar);
      case '/': return run(() => showDialog(shortcutsDialog));
      case ',': return run(() => showDialog(settingsDialog));
      case 'f': return run(() => view.showFind());
      case 'g': return run(() => view.findNext(false));
      case '=': case '+': return run(() => zoom(1));
      case '-': return run(() => zoom(-1));
      case '0': return run(() => zoom(0));
      case 'b': if (mode === 'read') return run(() => view.format('bold')); return;
      case 'i': if (mode === 'read') return run(() => view.format('italic')); return;
      case 'k': if (mode === 'read') return run(() => view.format('link')); return;
      case "'": if (mode === 'read') return run(() => view.format('quote')); return;
      case 'w': return run(() => {
        const open = document.querySelector('dialog[open]');
        if (open) { open.close(); return; }
        if (view.findOpen) { view.findOpen = false; return; }
        if (mode !== 'read' && view.editor.closeFind()) return;
        wb.act(wb.closeTab());
      });
      default: return;
    }
  }

  // Room for the sidebar's own buttons, and at least half the window for reading. Fitting a smaller
  // window does not change the saved width.
  const fitSidebar = (width) => Math.max(172, Math.min(Math.round(width), Math.floor(windowWidth / 2)));
  const sidebarWidth = $derived(fitSidebar(dragged ?? wb.prefs.values.sidebarWidth));

  function dragSidebar(event) {
    if (event.button !== 0) return;
    const { target, pointerId, clientX } = event;
    const start = sidebarWidth;
    target.setPointerCapture(pointerId);
    const move = (e) => { dragged = start + e.clientX - clientX; };
    const end = () => {
      target.removeEventListener('pointermove', move);
      // A click, such as each of a double-click's, moves nothing.
      if (dragged !== null) wb.act(wb.prefs.update({ sidebarWidth }));
      dragged = null;
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('lostpointercapture', end, { once: true });
  }

  function dragDivider(event) {
    const box = columns.getBoundingClientRect();
    const target = event.target;
    target.setPointerCapture(event.pointerId);
    let ratio = wb.prefs.values.paneRatio;
    const move = (e) => {
      ratio = Math.min(0.78, Math.max(0.22, (e.clientX - box.left) / box.width));
      columns.style.setProperty('--pane-ratio', ratio);
    };
    const up = () => { target.removeEventListener('pointermove', move); wb.act(wb.prefs.update({ paneRatio: ratio })); };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up, { once: true });
  }

  onMount(() => {
    window.addEventListener('keydown', guard, true);
    // The window itself never scrolls; only the panes do.
    const pin = () => { if (window.scrollY || window.scrollX) window.scrollTo(0, 0); };
    window.addEventListener('scroll', pin);
    window.addEventListener('focus', () => wb.returned());
    // While the window closes a drop is refused like any other input; it would miss the session.
    wb.platform.onDrop({
      over: ({ x, y }) => { wb.dropTarget = dropTargetAt(wb, x, y); },
      leave: () => { wb.dropTarget = null; },
      drop: (paths, point) => {
        wb.dropTarget = null;
        if (!wb.frozen && !wb.switching) wb.act(wb.openPaths(paths, dropTargetAt(wb, point.x, point.y) ?? undefined));
      },
    });
    // A tab dragged over from another window. Nothing says when it left, so the mark goes by itself.
    let fade;
    wb.act(wb.platform.listen('tab-over', ({ payload }) => {
      wb.dropTarget = { pane: dropTargetAt(wb, payload.x, payload.y)?.pane ?? wb.pane };
      clearTimeout(fade);
      fade = setTimeout(() => { wb.dropTarget = null; }, 400);
    }));
    wb.act((async () => {
      await wb.init();
      const values = wb.prefs.values;
      if (values.updates && Date.now() - values.lastUpdateCheck > 86_400_000) await checkForUpdates(false);
    })());
    return () => window.removeEventListener('keydown', guard, true);
  });
</script>

<svelte:window bind:innerWidth={windowWidth} />
<svelte:document onkeydown={keydown} />

<div id="app" class:no-sidebar={!wb.prefs.values.sidebar || wb.focusMode} class:focus={wb.focusMode} class:resizing={dragged !== null} style:--sidebar="{sidebarWidth}px">
  <Sidebar {actions} />
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div id="sidebar-divider" role="separator" title={t('Arrastra para ajustar el ancho de la barra lateral. Haz doble clic para restablecerlo.')} onpointerdown={dragSidebar} ondblclick={() => wb.act(wb.prefs.update({ sidebarWidth: SIDEBAR_WIDTH }))}></div>
  <div id="columns" class:two={wb.panes.length === 2} bind:this={columns} style:--pane-ratio={wb.prefs.values.paneRatio}>
    {#each wb.panes as pane (pane.id)}
      <Pane {pane} {actions} />
    {/each}
    {#if wb.panes.length === 2}<div id="pane-divider" role="separator" onpointerdown={dragDivider}></div>{/if}
  </div>
</div>
<ContextMenu />
<FilePlace />
{#if wb.picker === 'files'}<QuickOpen />{:else if wb.picker === 'text'}<FolderSearch />{:else if wb.picker === 'tabs'}<AllTabs />{/if}
{#if wb.historyOf}<HistoryDialog />{/if}

<SettingsDialog bind:dialog={settingsDialog} openShortcuts={() => showDialog(shortcutsDialog)} checkUpdates={(user) => wb.act(checkForUpdates(user))} />
<ShortcutsDialog bind:dialog={shortcutsDialog} />
<PasteDialog bind:this={paste} bind:dialog={pasteDialog} bind:text={pasteText} onread={(text) => wb.showPasted(text)} />
<Toast />
<div id="freeze" hidden={wb.ready && !wb.frozen && !wb.switching}></div>
