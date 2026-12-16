<script setup lang="ts">
import site from "./data/site.json";
</script>

<template>
  <header>
    <RouterLink to="/">{{ site.name }}</RouterLink>
    <nav aria-label="Main navigation">
      <RouterLink to="/parks">The parks</RouterLink>
      <RouterLink to="/visit">Plan your visit</RouterLink>
    </nav>
  </header>
  <main><RouterView /></main>
  <footer>{{ site.footer }}</footer>
</template>
