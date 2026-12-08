<script setup lang="ts">
import { computed } from 'vue'
import type { PageStats } from '../../../shared/types.ts'
import { bytes, ms, path } from '../../format.ts'

const props = defineProps<{ pages: PageStats[] }>()
const sorted = computed(() => [...props.pages].sort((a, b) => b.p95Ms - a.p95Ms))
const maxP95 = computed(() => Math.max(1, ...props.pages.map((p) => p.p95Ms)))
</script>

<template>
  <table>
    <thead>
      <tr>
        <th>Page</th>
        <th class="r">Requests</th>
        <th class="r">Average</th>
        <th class="r">p95</th>
        <th style="width: 22%"></th>
        <th class="r">Errors</th>
        <th class="r">Size</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="p in sorted" :key="p.url">
        <td class="page" :title="p.url"><code>{{ path(p.url) }}</code></td>
        <td class="r">{{ p.requests }}</td>
        <td class="r">{{ ms(p.avgMs) }}</td>
        <td class="r">{{ ms(p.p95Ms) }}</td>
        <td><div class="bar"><div :style="{ width: (p.p95Ms / maxP95) * 100 + '%' }" /></div></td>
        <td class="r">
          <span v-if="p.errors" class="badge badge-high">{{ p.errors }}</span>
          <span v-else class="muted">0</span>
        </td>
        <td class="r">{{ bytes(p.avgBytes) }}</td>
      </tr>
    </tbody>
  </table>
</template>

<style scoped>
.page {
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bar {
  height: 8px;
  margin-top: 7px;
  border-radius: 4px;
  background: var(--surface-2);
}
.bar div {
  height: 100%;
  border-radius: 4px;
  background: var(--series-2);
}
</style>
