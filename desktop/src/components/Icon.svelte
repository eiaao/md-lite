<script>
  import { icon } from '../lib/icons.js';
  let { name, size = 16 } = $props();
</script>

{@html icon(name, size)}
