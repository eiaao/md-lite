<script>
  import { getContext, onMount, tick, untrack } from 'svelte';
  import { t, setLanguage, resolveLanguage, currentLanguage } from '../i18n.svelte.js';
  import { accents, widths } from '../lib/prefs.svelte.js';
  import { titleOf } from '../lib/workbench.svelte.js';
  import { welcome } from '../welcome.js';
  import Sidebar from './Sidebar.svelte';
  import Pane from './Pane.svelte';
  import SettingsDialog from './SettingsDialog.svelte';
  import ShortcutsDialog from './ShortcutsDialog.svelte';
  import PasteDialog from './PasteDialog.svelte';
  import Toast from './Toast.svelte';

  const repository = 'eiaao/md-lite';
  const wb = getContext('wb');
  const view = getContext('view');
  let settingsDialog = $state(), shortcutsDialog = $state(), pasteDialog = $state(), paste = $state();
  let pasteText = $state('');

  // ------------------------------------------------------------ preferences on screen

  $effect(() => {
    const values = wb.prefs.values;
    const root = document.documentElement;
    root.dataset.theme = values.theme === 'system' ? (view.systemDark ? 'dark' : 'light') : values.theme;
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
        view.documentReplaced(tab);
      }
    });
  });

  $effect(() => {
    const doc = wb.doc;
    if (!wb.ready || !doc) return;
    wb.act(wb.invoke('set_title', { windowLabel: wb.windowLabel, title: `${doc.dirty ? '• ' : ''}${titleOf(doc)} — MD Lite` }));
  });

  // ------------------------------------------------------------ actions

  function showDialog(dialog) {
    for (const open of document.querySelectorAll('dialog[open]')) open.close();
    dialog.showModal();
  }

  async function openDialog() {
    const path = await wb.platform.openDialog();
    if (path) await wb.openPath(path);
  }

  async function openFolder() {
    const path = await wb.platform.folderDialog();
    if (path) await wb.setWorkspace(path);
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
    if (view.focusMode) { view.focusMode = false; wb.act(wb.prefs.update({ sidebar: true })); }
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

  const actions = {
    openDialog: () => wb.act(openDialog()),
    openFolder: () => wb.act(openFolder()),
    newNote: () => wb.act(newNote()),
    openPaste,
    openSettings: () => showDialog(settingsDialog),
    toggleSidebar,
    zoom,
    star: () => wb.act(wb.invoke('open_external', { url: `https://github.com/${repository}` })),
  };

  // ------------------------------------------------------------ keyboard

  /** Before anything else: no page reloads, and no input until the window is ready or while it closes. */
  function guard(event) {
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (event.key === 'F5' || (mod && event.shiftKey && key === 'r')) { event.preventDefault(); event.stopPropagation(); return; }
    // A tab being closed or reloaded waits for that too: no Save As, paste or close on it meanwhile.
    if (!wb.ready || wb.frozen || wb.doc?.frozen) { event.preventDefault(); event.stopPropagation(); }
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
      const altFormats = { 1: 'heading1', 2: 'heading2', 3: 'heading3', 0: 'paragraph', t: 'table' };
      const code = event.code.replace(/^(Digit|Key)/, '').toLowerCase();
      if (mode === 'read' && altFormats[code]) return run(() => view.format(altFormats[code]));
      return;
    }
    if (event.shiftKey) {
      if (key === 's') return run(() => wb.act(wb.saveAs()));
      if (key === 'o') return run(actions.openFolder);
      if (key === 'v') return run(openPaste);
      if (key === 'f') return run(() => { view.focusMode = !view.focusMode; });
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

  onMount(() => {
    window.addEventListener('keydown', guard, true);
    // The window itself never scrolls; only the panes do.
    const pin = () => { if (window.scrollY || window.scrollX) window.scrollTo(0, 0); };
    window.addEventListener('scroll', pin);
    window.addEventListener('focus', () => { if (wb.workspace) wb.act(wb.refreshWorkspace()); });
    // While the window closes a drop is refused like any other input; it would miss the session.
    wb.platform.onDrop((paths) => { if (!wb.frozen) wb.act(wb.openPaths(paths)); });
    wb.act((async () => {
      await wb.init();
      const values = wb.prefs.values;
      if (values.updates && Date.now() - values.lastUpdateCheck > 86_400_000) await checkForUpdates(false);
    })());
    return () => window.removeEventListener('keydown', guard, true);
  });
</script>

<svelte:document onkeydown={keydown} />

<div id="app" class:no-sidebar={!wb.prefs.values.sidebar || view.focusMode} class:focus={view.focusMode}>
  <Sidebar {actions} />
  <Pane pane={wb.pane} {actions} />
</div>

<SettingsDialog bind:dialog={settingsDialog} openShortcuts={() => showDialog(shortcutsDialog)} checkUpdates={(user) => wb.act(checkForUpdates(user))} />
<ShortcutsDialog bind:dialog={shortcutsDialog} />
<PasteDialog bind:this={paste} bind:dialog={pasteDialog} bind:text={pasteText} onread={(text) => wb.showPasted(text)} />
<Toast />
<div id="freeze" hidden={wb.ready && !wb.frozen}></div>
