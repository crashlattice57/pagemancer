<script lang="ts">
  import ParkCard from "../../lib/ParkCard.svelte";
  import { parks } from "../../lib/parks";

  let query = $state("");
  const matches = $derived(parks.filter(park =>
    [park.name, park.state].some(value => value.toLowerCase().includes(query.trim().toLowerCase()))
  ));
</script>

<h1>Explore the parks</h1>
<input type="search" aria-label="Filter parks" placeholder="Park or state" bind:value={query} />
<button type="button" title="Clear search" onclick={() => query = ""}>Clear search</button>
<div class="grid">
  {#each matches as park (park.name)}
    <ParkCard {park} label="Official park guide" />
  {/each}
</div>
{#if !matches.length}
  <p>No parks match your search.</p>
{/if}
