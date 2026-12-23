<script>
  import { getContext } from 'svelte';
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  const view = getContext('view');
  let { hidden } = $props();
  const groups = [
    [['heading1', 'H1', 'Título 1', 'Ctrl+Alt+1'], ['heading2', 'H2', 'Título 2', 'Ctrl+Alt+2'], ['heading3', 'H3', 'Título 3', 'Ctrl+Alt+3']],
    [['bold', 'B', 'Negrita', 'Ctrl+B'], ['italic', 'I', 'Cursiva', 'Ctrl+I'], ['strikethrough', 'S', 'Tachado', 'Ctrl+Shift+X'],
      ['code', 'code', 'Código en línea', 'Ctrl+Shift+K'], ['link', 'link', 'Enlace', 'Ctrl+K']],
    [['bulletList', 'list', 'Lista', 'Ctrl+Shift+7'], ['numberedList', 'listNumbered', 'Lista numerada', 'Ctrl+Shift+9'],
      ['taskList', 'check', 'Lista de tareas', 'Ctrl+Shift+L'], ['quote', 'quote', 'Cita', "Ctrl+'"]],
    [['codeBlock', 'braces', 'Bloque de código', 'Ctrl+Shift+M'], ['table', 'table', 'Tabla', 'Ctrl+Alt+T'], ['rule', 'minus', 'Separador', '']],
    [['undo', 'undo', 'Deshacer', 'Ctrl+Z'], ['redo', 'redo', 'Rehacer', 'Ctrl+Y']],
  ];
  const text = { H1: 'H1', H2: 'H2', H3: 'H3' };
</script>

<div class="p-formatbar" {hidden}>
  {#each groups as group, g}
    {#if g}<span class="sep"></span>{/if}
    {#each group as [action, glyph, label, keys] (action)}
      <button data-format={action} data-tip={keys ? `${t(label)} · ${keys}` : t(label)} aria-label={t(label)}
        onmousedown={(event) => event.preventDefault()} onclick={() => view.format(action)}>
        {#if text[glyph]}{glyph}{:else if glyph === 'B'}<b>B</b>{:else if glyph === 'I'}<i>I</i>{:else if glyph === 'S'}<s>S</s>{:else}<Icon name={glyph} />{/if}
      </button>
    {/each}
  {/each}
</div>
