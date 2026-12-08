<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Category, Finding } from '../../../shared/types.ts'

const props = defineProps<{ findings: Finding[] }>()

const names: Record<Category, string> = {
  server: 'Server',
  caching: 'Caching',
  assets: 'Page assets',
  umbraco: 'Umbraco',
  load: 'Under load',
  security: 'Security',
}
const filter = ref<Category | 'all'>('all')
const categories = computed(() => [...new Set(props.findings.map((f) => f.category))])
const shown = computed(() => props.findings.filter((f) => filter.value === 'all' || f.category === filter.value))
const sevLabel = { high: 'High', medium: 'Medium', low: 'Low', info: 'Info' }
</script>

<template>
  <div>
    <div v-if="findings.length" class="chips" role="tablist">
      <button type="button" class="chip" :class="{ on: filter === 'all' }" @click="filter = 'all'">All ({{ findings.length }})</button>
      <button v-for="c in categories" :key="c" type="button" class="chip" :class="{ on: filter === c }" @click="filter = c">
        {{ names[c] }} ({{ findings.filter((f) => f.category === c).length }})
      </button>
    </div>
    <p v-if="!findings.length" class="muted">No issues found. Nice work.</p>
    <ul class="list">
      <li v-for="f in shown" :key="f.id">
        <details :open="f.severity === 'high'">
          <summary>
            <span class="badge" :class="'badge-' + f.severity">{{ sevLabel[f.severity] }}</span>
            <span class="title">{{ f.title }}</span>
            <span class="cat muted">{{ names[f.category] }}</span>
          </summary>
          <div class="content">
            <p>{{ f.detail }}</p>
            <p class="rec"><b>What to do:</b> {{ f.recommendation }}</p>
            <ul v-if="f.evidence?.length" class="evidence">
              <li v-for="e in f.evidence" :key="e"><code>{{ e }}</code></li>
            </ul>
          </div>
        </details>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}
.chip {
  border: 1px solid var(--border);
  background: var(--surface);
  border-radius: 999px;
  padding: 3px 12px;
  font-size: 13px;
  cursor: pointer;
}
.chip.on {
  background: var(--text);
  color: var(--surface);
  border-color: var(--text);
}
.list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
}
details {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
}
summary {
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
  list-style: none;
}
summary::-webkit-details-marker {
  display: none;
}
.title {
  font-weight: 500;
  flex: 1;
}
.cat {
  font-size: 12px;
}
.content {
  padding: 8px 0 0;
  font-size: 14px;
}
.content p {
  margin: 0 0 8px;
}
.rec {
  background: var(--surface-2);
  border-radius: 8px;
  padding: 8px 10px;
}
.evidence {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 4px;
  font-size: 13px;
}
</style>
