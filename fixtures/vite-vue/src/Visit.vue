<script setup lang="ts">
const tip = "Save a map before you leave home.";
</script>

<template>
  <h1>Before you go</h1>
  <p>Check <strong>current conditions</strong> on the <a href="https://www.nps.gov/">National Park Service website</a> before choosing a route.</p>
  <h2>Trip checklist</h2>
  <ul>
    <li>{{ tip }}</li>
    <li>Check which park entrances are open.</li>
    <li>Look up the forecast for your trailhead.</li>
  </ul>
</template>
