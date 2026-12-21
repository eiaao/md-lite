<script>
  import { getContext } from 'svelte';
  const wb = getContext('wb');
  let visible = $state(false);
  $effect(() => {
    if (!wb.message) return;
    visible = true;
    const timer = setTimeout(() => { visible = false; }, 4500);
    return () => clearTimeout(timer);
  });
</script>

<div id="toast" hidden={!visible}>{wb.message?.text}</div>
