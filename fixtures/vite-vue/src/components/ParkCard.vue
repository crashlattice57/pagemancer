<script setup lang="ts">
import type { parks } from "../data/parks";

defineProps<{ park: (typeof parks)[number]; label: string }>();
</script>

<template>
  <article>
    <h2>{{ park.name }}</h2>
    <small>{{ park.state }}</small>
    <p>{{ park.summary }}</p>
    <p>{{ `${park.name} became a national park in ${park.established}.` }}</p>
    <p>{{ park.area }}</p>
    <a :href="park.url">{{ label }}</a>
  </article>
</template>
