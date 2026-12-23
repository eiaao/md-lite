<script>
  import { getContext, onMount } from 'svelte';
  import { t } from '../i18n.svelte.js';
  let { tab, url, details, fail } = $props();
  const wb = getContext('wb');
  let container = $state();
  let file = null;

  onMount(() => {
    let gone = false;
    (async () => {
      const { openPDF } = await import('../lib/pdf.js');
      if (gone) return;
      const opened = await openPDF(container, url, { page: tab.viewedPage, onPage: (page) => { tab.viewedPage = page; } });
      if (gone) { await opened.close(); return; }
      file = opened;
      tab.viewer = { zoom: (steps) => file.zoom(1.25 ** steps), fit: file.fit };
      details(t('%d páginas', file.pages));
    })().catch((error) => { console.error(error); if (!gone) fail(); });
    return () => { gone = true; file?.close().catch((error) => console.error(error)); };
  });

  function wheel(event) {
    if (!event.ctrlKey || !file) return;
    event.preventDefault();
    file.zoom(1.25 ** (-event.deltaY / 100), [event.clientX, event.clientY]);
  }

  // Links inside the file are its own; the others go to the browser.
  function click(event) {
    const href = event.target.closest('a[href]')?.getAttribute('href') ?? '';
    if (!/^(https?:|mailto:)/i.test(href)) return;
    event.preventDefault();
    wb.act(wb.invoke('open_external', { url: href }));
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="pdf" bind:this={container} onwheel={wheel} onclick={click}><div class="pdfViewer"></div></div>
