<script setup lang="ts">
import { computed, ref } from "vue";
import ParkCard from "./components/ParkCard.vue";
import { parks } from "./data/parks";

const query = ref("");
const matches = computed(() => parks.filter(park =>
  [park.name, park.state].some(value => value.toLowerCase().includes(query.value.trim().toLowerCase()))
));
</script>

<template>
  <h1>Explore the parks</h1>
  <input v-model="query" type="search" aria-label="Filter parks" placeholder="Park or state" />
  <button type="button" title="Clear search" @click="query = ''">Clear search</button>
  <div class="grid">
    <ParkCard v-for="park in matches" :key="park.name" :park="park" :label="'Official park guide'" />
  </div>
  <p v-if="!matches.length">No parks match your search.</p>
</template>
