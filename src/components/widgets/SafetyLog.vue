<script setup lang="ts">
import type { SafetyNote } from '../../../shared/types.ts'

defineProps<{ notes: SafetyNote[] }>()
const badge = { info: ['badge-neutral', 'Info'], warn: ['badge-low', 'Limited'], stop: ['badge-high', 'Stopped'] } as const
</script>

<template>
  <ul>
    <li v-for="(n, i) in notes" :key="i">
      <span class="badge" :class="badge[n.level][0]">{{ badge[n.level][1] }}</span>
      <span>{{ n.message }}</span>
    </li>
  </ul>
</template>

<style scoped>
ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
  font-size: 14px;
}
li {
  display: flex;
  gap: 10px;
  align-items: baseline;
}
</style>
