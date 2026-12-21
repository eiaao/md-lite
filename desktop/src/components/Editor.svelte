<script>
  let { host = $bindable(), hidden } = $props();
</script>

<section id="editor" {hidden} bind:this={host}></section>
