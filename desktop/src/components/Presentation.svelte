<script>
  // One slide at a time over the whole screen (macOS Presentation). Arrows, space and clicks move;
  // Escape ends. Text is set large and shrinks only when a slide would not fit.
  import { getContext, onMount, tick, untrack } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import { renderDiagrams } from '../render.js';
  import { renderDocument, resolveImages } from '../lib/page.js';
  import { renderMath } from '../lib/math.js';
  import { splitSlides } from '../lib/slides.js';
  const wb = getContext('wb');
  const tab = untrack(() => wb.presenting);
  const view = untrack(() => wb.paneOf(tab).view);
  const slides = splitSlides(tab.doc.text);
  // The slide that was being read; a heading just gone to is a little below the top.
  const reading = tab.mode === 'read' ? view.readerTopLine(30) : view.editor.topLine();
  let index = $state(Math.max(0, slides.findLastIndex(({ line }) => line <= reading)));
  let screen = $state(), article = $state();
  /** The pointer hides until it moves. */
  let pointer = $state(false);

  const fullscreen = (on) => wb.act(wb.invoke('set_fullscreen', { windowLabel: wb.windowLabel, fullscreen: on }));
  function end() { wb.presenting = null; }
  function move(step) {
    if (index + step >= slides.length) end(); else index = Math.max(0, index + step);
  }

  /** Large type first, smaller only when the slide does not fit. */
  function fit() {
    if (!article) return;
    let size = Math.min(40, Math.max(24, screen.clientHeight / 26));
    const room = screen.clientHeight - 120;
    for (;;) {
      article.style.setProperty('--font-size', `${size}px`);
      if (article.offsetHeight <= room || size <= 14) return;
      size = Math.max(14, Math.floor(size * 0.88));
    }
  }

  $effect(() => {
    const { text } = slides[index];
    const { dark } = view;
    article.replaceChildren(renderDocument({ text, kind: 'markdown', link: tab.doc.link }, { allowRemote: tab.remote }).fragment);
    screen.scrollTop = 0;
    // Each of these can change how much room the slide takes; pictures tell by `load`.
    for (const drawn of [renderMath(article), renderDiagrams(article, dark), resolveImages(article, tab.doc.path, wb)]) wb.act(Promise.resolve(drawn).then(fit));
    fit();
  });

  const keys = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, Enter: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 };
  function keydown(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === 'Escape' || event.key.toLowerCase() === 'q') end();
    else if (event.key === ' ') move(event.shiftKey ? -1 : 1);
    else if (event.key === 'Home') index = 0;
    else if (event.key === 'End') index = slides.length - 1;
    else if (keys[event.key]) move(keys[event.key]);
  }

  function click(event) {
    event.preventDefault();
    const href = event.target.closest('a[href]')?.getAttribute('href');
    if (!href || href.startsWith('#')) { move(event.shiftKey ? -1 : 1); return; }
    const { link } = tab.doc;
    const address = link && URL.canParse(href, link) ? new URL(href, link).href : href;
    if (/^(https?:|mailto:)/i.test(address)) wb.act(wb.invoke('open_external', { url: address }));
  }

  onMount(() => {
    fullscreen(true);
    screen.focus();
    window.addEventListener('keydown', keydown, true);
    return () => {
      window.removeEventListener('keydown', keydown, true);
      fullscreen(false);
      // A pane that went meanwhile has nothing to focus.
      tick().then(() => { if (wb.view.shown) wb.view.focus(); });
    };
  });
</script>

<!-- Switching to another program ends the show, as on macOS. -->
<svelte:window onblur={end} onresize={fit} />

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex -->
<section id="presentation" tabindex="0" aria-label={t('Presentar')} class:pointer bind:this={screen} onclick={click} onpointermove={(event) => { if (event.movementX || event.movementY) pointer = true; }} onloadcapture={fit}>
  <article class="markdown" bind:this={article}></article>
  <span id="slide-count">{index + 1} / {slides.length}</span>
</section>
