<script setup lang="ts">
defineProps<{ tiles: { label: string; value: string; note?: string; tone?: 'good' | 'bad' }[] }>()
</script>

<template>
  <div class="tiles">
    <div v-for="t in tiles" :key="t.label" class="tile">
      <div class="label">{{ t.label }}</div>
      <div class="value" :class="t.tone">{{ t.value }}</div>
      <div v-if="t.note" class="note">{{ t.note }}</div>
    </div>
  </div>
</template>

<style scoped>
.tiles {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 10px;
}
.tile {
  background: var(--surface-2);
  border-radius: 10px;
  padding: 12px 14px;
}
.label {
  font-size: 12px;
  color: var(--text-2);
}
.value {
  font-size: 24px;
  font-weight: 600;
  margin-top: 2px;
}
.value.bad {
  color: var(--critical-text);
}
.value.good {
  color: var(--good-text);
}
.note {
  font-size: 12px;
  color: var(--text-2);
}
</style>
