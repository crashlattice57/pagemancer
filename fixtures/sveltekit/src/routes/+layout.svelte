<script lang="ts">
  import site from "../lib/site.json";
  import "../style.css";

  let { children } = $props();
</script>

<svelte:head>
  <title>Three Parks | National park guide</title>
</svelte:head>

<header>
  <a href="/">{site.name}</a>
  <nav aria-label="Main navigation">
    <a href="/parks">The parks</a>
    <a href="/visit">Plan your visit</a>
  </nav>
</header>
<main>{@render children()}</main>
<footer>{site.footer}</footer>
