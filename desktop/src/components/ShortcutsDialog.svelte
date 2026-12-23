<script>
  import { t } from '../i18n.svelte.js';
  let { dialog = $bindable() } = $props();
  const sections = [
    ['Vista', [['Lectura', 'Ctrl 1'], ['Editor', 'Ctrl 2'], ['Código', 'Ctrl 3'], ['Dividida', 'Ctrl 4'], ['Alternar lectura y edición', 'Ctrl E'],
      ['Mostrar u ocultar la barra lateral', 'Ctrl \\'], ['Modo enfoque', 'Ctrl ⇧ F'], ['Presentar', 'Ctrl Alt ↵'], ['Aumentar / reducir texto', 'Ctrl + −'], ['Tamaño original', 'Ctrl 0']]],
    ['Archivo', [['Nueva pestaña', 'Ctrl T'], ['Cerrar pestaña', 'Ctrl W'], ['Cambiar de pestaña', 'Ctrl ⇥'], ['Todas las pestañas', 'Ctrl ⇧ \\'], ['Nueva nota', 'Ctrl N'], ['Nueva ventana', 'Ctrl ⇧ N'], ['Abrir', 'Ctrl O'],
      ['Abrir carpeta de trabajo', 'Ctrl ⇧ O'], ['Abrir enlace…', 'Ctrl L'], ['Abrir rápido…', 'Ctrl Alt P'], ['Buscar en la carpeta…', 'Ctrl Alt ⇧ F'], ['Guardar', 'Ctrl S'], ['Guardar como…', 'Ctrl ⇧ S'],
      ['Pegar Markdown', 'Ctrl ⇧ V'], ['Volver a cargar', 'Ctrl R'], ['Imprimir…', 'Ctrl P'], ['Abrir en Terminal', 'Ctrl Alt O'], ['Ejecutar', 'Ctrl Alt R'], ['Preferencias', 'Ctrl ,']]],
    ['Edición', [['Deshacer', 'Ctrl Z'], ['Rehacer', 'Ctrl Y'], ['Copiar todo el texto', 'Ctrl ⇧ C'], ['Buscar', 'Ctrl F'], ['Buscar siguiente / anterior', 'F3 ⇧F3'],
      ['Continuar lista o cita', '↵'], ['Sangrar / quitar sangría', '⇥ ⇧⇥']]],
    ['Formato', [['Negrita', 'Ctrl B'], ['Cursiva', 'Ctrl I'], ['Tachado', 'Ctrl ⇧ X'], ['Código en línea', 'Ctrl ⇧ K'], ['Enlace', 'Ctrl K'],
      ['Título 1, 2, 3', 'Ctrl Alt 1–3'], ['Texto normal', 'Ctrl Alt 0'], ['Lista', 'Ctrl ⇧ 7'], ['Lista numerada', 'Ctrl ⇧ 9'],
      ['Lista de tareas', 'Ctrl ⇧ L'], ['Cita', "Ctrl '"], ['Bloque de código', 'Ctrl ⇧ M'], ['Tabla', 'Ctrl Alt T']]],
    ['Navegación', [['Título anterior', 'Ctrl Alt ↑'], ['Título siguiente', 'Ctrl Alt ↓'], ['Mover al panel izquierdo', 'Ctrl Alt ←'],
      ['Mover al panel derecho', 'Ctrl Alt →'], ['Cerrar panel', 'Ctrl Alt W'], ['Mover a una ventana nueva', 'Ctrl Alt N'], ['Atajos de teclado', 'Ctrl /']]],
  ];
</script>

<dialog id="shortcuts" bind:this={dialog}>
  <form method="dialog">
    <div class="dialog-head">
      <div><h2>{t('Atajos de teclado')}</h2><p class="muted">{t('Todo MD Lite, sin soltar el teclado.')}</p></div>
      <button value="close">{t('Cerrar')}</button>
    </div>
    <div id="shortcut-grid">
      {#each sections as [section, rows] (section)}
        <section>
          <h3>{t(section)}</h3>
          {#each rows as [label, keys] (label)}
            <div class="shortcut"><span>{t(label)}</span><span class="keys">{#each keys.split(' ') as key}<kbd>{key}</kbd>{/each}</span></div>
          {/each}
        </section>
      {/each}
    </div>
  </form>
</dialog>
