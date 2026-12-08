<script setup lang="ts">
import { computed } from 'vue'
import type { PageAnalysis } from '../../../shared/types.ts'
import { bytes, path } from '../../format.ts'

const props = defineProps<{ a: PageAnalysis }>()
const WEEK = 7 * 24 * 3600

const byType = computed(() => {
  const types = ['image', 'js', 'css', 'font', 'other'] as const
  const names = { image: 'Images', js: 'JavaScript', css: 'CSS', font: 'Fonts', other: 'Other' }
  const total = props.a.assetsTotalBytes + props.a.htmlBytes || 1
  const rows = types
    .map((t) => {
      const list = props.a.assets.filter((x) => x.type === t)
      return { name: names[t], count: list.length, bytes: list.reduce((n, x) => n + x.bytes, 0) }
    })
    .filter((r) => r.count)
  rows.unshift({ name: 'HTML', count: 1, bytes: props.a.htmlBytes })
  return rows.map((r) => ({ ...r, share: r.bytes / total }))
})
const largest = computed(() => props.a.assets.slice(0, 8))
</script>

<template>
  <div class="assets">
    <table>
      <thead>
        <tr>
          <th>Type</th>
          <th class="r">Files</th>
          <th class="r">Size</th>
          <th style="width: 40%">Share of page weight</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in byType" :key="r.name">
          <td>{{ r.name }}</td>
          <td class="r">{{ r.count }}</td>
          <td class="r">{{ bytes(r.bytes) }}</td>
          <td>
            <div class="share" :title="(r.share * 100).toFixed(0) + '%'"><div :style="{ width: Math.max(1, r.share * 100) + '%' }" /></div>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-if="a.assetsSkipped" class="muted small">{{ a.assetsSkipped }} more files referenced but not fetched (limit 40).</p>

    <h3>Largest files</h3>
    <table>
      <thead>
        <tr>
          <th>File</th>
          <th class="r">Size</th>
          <th>Compressed</th>
          <th>Browser cache</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="x in largest" :key="x.url">
          <td class="file" :title="x.url">
            <code>{{ path(x.url) }}</code><span v-if="!x.sameOrigin" class="muted"> (external)</span>
          </td>
          <td class="r">{{ bytes(x.bytes) }}</td>
          <td>
            <span v-if="x.compressed" class="badge badge-good">Yes</span>
            <span v-else-if="x.type === 'image' || x.type === 'font'" class="muted">n/a</span>
            <span v-else class="badge badge-medium">No</span>
          </td>
          <td>
            <span v-if="(x.maxAgeSec ?? 0) >= WEEK" class="badge badge-good">{{ Math.round((x.maxAgeSec ?? 0) / 86400) }} days</span>
            <span v-else class="badge badge-low">{{ x.maxAgeSec ? Math.round(x.maxAgeSec / 60) + ' min' : 'None' }}</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.assets {
  display: grid;
  gap: 10px;
}
h3 {
  font-size: 13px;
  font-weight: 600;
  margin-top: 6px;
}
.share {
  height: 8px;
  border-radius: 4px;
  background: var(--surface-2);
  margin-top: 6px;
}
.share div {
  height: 100%;
  border-radius: 4px;
  background: var(--series-1);
}
.file {
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.small {
  font-size: 12px;
  margin: 0;
}
</style>
