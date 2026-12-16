<script setup lang="ts">
const tagline = "A field guide to Yellowstone, Yosemite and Zion";
</script>

<template>
  <h1>Geysers, granite and sandstone</h1>
  <p>{{ tagline }}</p>
  <img src="/images/valley.svg" alt="A river winds between pine trees and sunlit cliffs" />
  <h2>Where would you start?</h2>
  <p>Watch <strong>Old Faithful</strong> erupt in Yellowstone, or <RouterLink to="/parks">compare the parks</RouterLink> to find a valley or canyon to explore.</p>
  <RouterLink class="button" to="/visit">Plan your visit</RouterLink>
</template>
