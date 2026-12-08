<script setup lang="ts">
defineProps<{ title: string; subtitle?: string; span?: number }>()
</script>

<template>
  <section class="widget" :style="{ '--span': span ?? 12 }">
    <header>
      <div>
        <h2>{{ title }}</h2>
        <p v-if="subtitle" class="muted">{{ subtitle }}</p>
      </div>
      <slot name="actions" />
    </header>
    <div class="body"><slot /></div>
  </section>
</template>

<style scoped>
.widget {
  grid-column: span var(--span);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  padding: 16px 18px 18px;
  min-width: 0;
}
header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  margin-bottom: 12px;
}
h2 {
  font-size: 15px;
  font-weight: 600;
}
p {
  margin: 2px 0 0;
  font-size: 13px;
}
@media (max-width: 960px) {
  .widget {
    grid-column: span 12;
  }
}
</style>
