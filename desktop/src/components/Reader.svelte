<script>
  import { linkedPath } from '../lib/paths.js';
  import { isOffice, kindOfName } from '../lib/fileTypes.js';
  import { isWeb, webName } from '../lib/web.js';
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  let { reader = $bindable(), article = $bindable(), marks = $bindable(), hidden } = $props();
  const wb = getContext('wb');
  const view = getContext('view');
  const pane = getContext('pane');

  async function click(event) {
    const copy = event.target.closest('.copy');
    if (copy) {
      const code = copy.closest('.codeblock')?.querySelector('code')?.textContent ?? '';
      await navigator.clipboard.writeText(code);
      copy.classList.add('copied');
      copy.title = t('Copiado');
      setTimeout(() => { copy.classList.remove('copied'); copy.title = t('Copiar'); }, 1500);
      return;
    }
    const run = event.target.closest('.run');
    if (run) {
      const box = run.closest('.codeblock');
      if (box) await wb.runCode(pane.selected, box.querySelector('code').textContent, box.dataset.language ?? '');
      return;
    }
    const task = event.target.closest('input.task');
    if (task) {
      event.preventDefault();
      if (task.dataset.line) view.toggleTask(Number(task.dataset.line));
      return;
    }
    const link = event.target.closest('a[href]');
    if (!link) return;
    event.preventDefault();
    if (link.dataset.wiki) { await wb.openWikiLink(link.dataset.wiki, pane.selected); return; }
    let href = link.getAttribute('href');
    if (href.startsWith('#')) {
      const id = decodeURIComponent(href.slice(1));
      const target = article.querySelector(`[id="${CSS.escape(id)}"]`) ?? article.querySelector(`[id="${CSS.escape(id.toLowerCase())}"]`);
      if (target) reader.scrollTop += target.getBoundingClientRect().top - reader.getBoundingClientRect().top - 18;
      return;
    }
    // In a document from the web, links are relative to it.
    const { link: base } = pane.selected.doc;
    if (base && URL.canParse(href, base)) href = new URL(href, base).href;
    if (isWeb(href) && URL.canParse(href) && kindOfName(webName(href)) === 'markdown') { await wb.openLink(href, { pane }); return; }
    if (/^(https?:|mailto:)/i.test(href)) { await wb.invoke('open_external', { url: href }); return; }
    const path = pane.selected.doc.path;
    const file = decodeURIComponent(href.split('#')[0]);
    if (path && (kindOfName(file) || isOffice(file))) await wb.openPath(linkedPath(path, file), { pane });
  }
</script>

<section class="p-reader" tabindex="-1" {hidden} bind:this={reader}>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
  <article class="p-doc markdown" bind:this={article} onclick={(event) => wb.act(click(event))}></article>
  <div class="p-marks" aria-hidden="true" bind:this={marks}></div>
</section>
