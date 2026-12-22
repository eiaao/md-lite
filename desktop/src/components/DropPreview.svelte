<script>
  import { t } from '../i18n.svelte.js';
  import Icon from './Icon.svelte';
  let { side } = $props();
  const [icon, label] = $derived(side === 'left' ? ['left', t('Abrir a la izquierda')]
    : side === 'right' ? ['right', t('Abrir a la derecha')] : ['plus', t('Abrir aquí en una pestaña')]);
</script>

<div class="p-drop" data-side={side}><div class="p-drop-label"><Icon name={icon} size={24} /><span>{label}</span></div></div>
