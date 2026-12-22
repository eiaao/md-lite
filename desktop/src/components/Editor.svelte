<script>
  let { host = $bindable(), hidden } = $props();
</script>

<section class="p-editor" {hidden} bind:this={host}></section>
