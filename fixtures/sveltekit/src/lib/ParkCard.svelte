<script lang="ts">
  import type { parks } from "./parks";

  let { park, label }: { park: (typeof parks)[number]; label: string } = $props();
</script>

<article>
  <h2>{park.name}</h2>
  <small>{park.state}</small>
  <p>{park.summary}</p>
  <p>{`${park.name} became a national park in ${park.established}.`}</p>
  <p>{park.area}</p>
  <a href={park.url}>{label}</a>
</article>
