<script>
  import { getContext, onMount } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import { accents } from '../lib/prefs.svelte.js';
  let { dialog = $bindable(), openShortcuts, openChangelog, checkUpdates } = $props();
  const wb = getContext('wb');
  let terminals = $state.raw([]);
  onMount(() => wb.act((async () => { terminals = await wb.invoke('list_terminals'); })()));
  const values = $derived(wb.prefs.values);
  const set = (patch) => wb.act(wb.prefs.update(patch));
  const groups = [
    ['theme', 'Apariencia', [['system', 'Sistema'], ['light', 'Claro'], ['dark', 'Oscuro']]],
    ['width', 'Ancho del texto', [['narrow', 'Estrecho'], ['normal', 'Normal'], ['wide', 'Ancho'], ['full', 'Completo']]],
    ['language', 'Idioma', [['system', 'Sistema'], ['zh-Hans', '简体中文', true], ['en', 'English', true], ['es', 'Español', true]]],
  ];
</script>

<dialog id="settings" bind:this={dialog}>
  <form method="dialog">
    <h2>{t('Preferencias')}</h2>
    {#each groups as [key, label, options] (key)}
      <!-- svelte-ignore a11y_label_has_associated_control -->
      <label class="field"><span>{t(label)}</span>
        <div class="segmented wide" data-setting={key}>
          {#each options as [value, text, literal] (value)}
            <button type="button" {value} class:active={values[key] === value} onclick={() => set({ [key]: value })}>{literal ? text : t(text)}</button>
          {/each}
        </div>
      </label>
    {/each}
    <div class="field"><span>{t('Color de acento')}</span>
      <div id="accents">
        {#each Object.entries(accents).filter(([name]) => name !== 'system') as [name, color] (name)}
          <button type="button" data-accent={name} title={name} style:background={color} class:active={values.accent === name} onclick={() => set({ accent: name })}></button>
        {/each}
      </div>
    </div>
    {#if terminals.length > 1}
      <label class="field inline"><span>{t('Terminal')}</span>
        <select id="terminal-setting" value={terminals.find(({ id }) => id === values.terminal)?.id ?? terminals[0].id} onchange={(event) => set({ terminal: event.target.value })}>
          {#each terminals as { id, name } (id)}<option value={id}>{name}</option>{/each}
        </select>
      </label>
    {/if}
    <hr>
    <label class="toggle"><input type="checkbox" id="remote-setting" checked={values.remote} onchange={(event) => set({ remote: event.target.checked })}><span>{t('Cargar siempre imágenes remotas')}</span></label>
    <label class="toggle"><input type="checkbox" id="update-setting" checked={values.updates} onchange={(event) => set({ updates: event.target.checked })}><span>{t('Buscar actualizaciones automáticamente')}</span></label>
    <div class="dialog-foot">
      <button type="button" class="link-button" id="settings-shortcuts" onclick={openShortcuts}>{t('Atajos de teclado')}</button>
      <button type="button" class="link-button" id="check-updates" onclick={checkUpdates}>{t('Buscar actualizaciones')}</button>
      <button type="button" class="link-button" id="open-changelog" onclick={openChangelog}>{t('Novedades')}</button>
      <span class="spacer"></span>
      <button value="close" class="default">{t('Cerrar')}</button>
    </div>
  </form>
</dialog>
