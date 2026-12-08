<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ codes: Record<string, number> }>()

const rows = computed(() => {
  const total = Object.values(props.codes).reduce((a, b) => a + b, 0) || 1
  return Object.entries(props.codes)
    .sort((a, b) => b[1] - a[1])
    .map(([code, count]) => {
      const n = Number(code)
      const kind = !n ? 'critical' : n >= 500 ? 'critical' : n >= 400 ? 'warning' : n >= 300 ? 'neutral' : 'good'
      const label = !n ? 'Failed' : n >= 500 ? 'Server error' : n >= 400 ? 'Client error' : n >= 300 ? 'Redirect' : 'OK'
      return { code, count, share: count / total, kind, label }
    })
})
</script>

<template>
  <p v-if="!rows.length" class="muted">No requests yet.</p>
  <ul v-else>
    <li v-for="r in rows" :key="r.code">
      <div class="line">
        <span><b>{{ r.code }}</b> <span class="muted">{{ r.label }}</span></span>
        <span class="num">{{ r.count.toLocaleString() }} · {{ (r.share * 100).toFixed(1) }}%</span>
      </div>
      <div class="track"><div :class="r.kind" :style="{ width: Math.max(0.5, r.share * 100) + '%' }" /></div>
    </li>
  </ul>
</template>

<style scoped>
ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 12px;
  font-size: 14px;
}
.line {
  display: flex;
  justify-content: space-between;
  margin-bottom: 4px;
}
.track {
  height: 8px;
  background: var(--surface-2);
  border-radius: 4px;
}
.track div {
  height: 100%;
  border-radius: 4px;
}
.good {
  background: var(--good);
}
.warning {
  background: var(--warning);
}
.critical {
  background: var(--critical);
}
.neutral {
  background: var(--axis);
}
</style>
