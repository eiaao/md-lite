<script>
  // A file that is not text, looked at in its tab: a picture, a PDF, sound or video. It is read only
  // once the tab has been in front, and then stays as it was left. A changed file gets a new one.
  import { getContext, untrack } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import { extensionOf, fileSize, viewerOf } from '../lib/fileTypes.js';
  import PictureViewer from './PictureViewer.svelte';
  import PdfViewer from './PdfViewer.svelte';
  let { tab, shown } = $props();
  const wb = getContext('wb');
  const { doc } = untrack(() => tab);
  const { path } = doc;
  const viewer = viewerOf(doc.kind);
  const url = wb.platform.assetURL(path, doc.baseline.hash);
  let started = $state(false);
  let failed = $state(false);
  let media = $state();

  $effect(() => { if (shown) started = true; else media?.pause(); });
  const details = (text) => { tab.viewed = [text, fileSize(doc.baseline.size)].filter(Boolean).join(' · '); };
  untrack(() => details(''));
  const fail = () => { failed = true; tab.viewer = null; };
</script>

<section class="p-viewer" class:behind={!shown}>
  {#if failed}
    <div class="viewer-failed" role="status">
      <span>{t('No se puede mostrar este archivo. Prueba a abrirlo con la aplicación predeterminada.')}</span>
      <button onclick={() => wb.act(wb.invoke('open_with_system', { path }))}>{t('Abrir con la aplicación predeterminada')}</button>
    </div>
  {:else if !started}
    <!-- Not looked at yet. -->
  {:else if viewer === 'image'}
    <PictureViewer {tab} {url} {details} {fail} />
  {:else if viewer === 'pdf'}
    <PdfViewer {tab} {url} {details} {fail} />
  {:else if /^(mp4|m4v|mov|webm)$/i.test(extensionOf(path))}
    <!-- svelte-ignore a11y_media_has_caption -->
    <video controls src={url} bind:this={media} onerror={fail} onloadedmetadata={() => { if (media.videoWidth) details(`${media.videoWidth} × ${media.videoHeight}`); }}></video>
  {:else}
    <audio controls src={url} bind:this={media} onerror={fail}></audio>
  {/if}
</section>
