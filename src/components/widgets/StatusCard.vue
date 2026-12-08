<script setup lang="ts">
import { computed } from 'vue'
import type { RunState } from '../../composables/useTestRun.ts'
import { duration } from '../../format.ts'

const props = defineProps<{ state: RunState }>()

const steps = [
  { id: 'preflight', name: 'Safety checks' },
  { id: 'analysis', name: 'Page analysis' },
  { id: 'discovery', name: 'Find pages' },
  { id: 'load', name: 'Traffic' },
  { id: 'report', name: 'Report' },
] as const

const current = computed(() => steps.findIndex((s) => s.id === props.state.phase))
const progress = computed(() => {
  const t = props.state.totals
  return t.plannedSec ? Math.min(1, t.elapsedSec / t.plannedSec) : 0
})
const counts = computed(() => {
  const f = props.state.report?.findings ?? []
  return {
    high: f.filter((x) => x.severity === 'high').length,
    medium: f.filter((x) => x.severity === 'medium').length,
    low: f.filter((x) => x.severity === 'low').length,
  }
})
</script>

<template>
  <div class="status">
    <template v-if="state.report">
      <div class="grade-row">
        <div class="grade" :data-grade="state.report.grade">{{ state.report.grade }}</div>
        <div>
          <div class="score num">{{ state.report.score }}<span class="muted">/100</span></div>
          <div class="muted small">Efficiency score</div>
        </div>
      </div>
      <div class="sev">
        <span class="badge badge-high">{{ counts.high }} high</span>
        <span class="badge badge-medium">{{ counts.medium }} medium</span>
        <span class="badge badge-low">{{ counts.low }} low</span>
      </div>
      <p v-if="state.report.load?.stopReason" class="muted small">{{ state.report.load.stopReason }}</p>
    </template>

    <template v-else-if="state.status === 'failed'">
      <span class="badge badge-high">Failed</span>
      <p class="err">{{ state.error ?? 'The test did not complete.' }}</p>
    </template>

    <template v-else>
      <ol class="steps">
        <li v-for="(s, i) in steps" :key="s.id" :class="{ done: i < current, now: i === current }">
          <span class="dot" />{{ s.name }}
        </li>
      </ol>
      <p class="muted small">{{ state.phaseMessage }}</p>
      <div v-if="state.phase === 'load'" class="bar" role="progressbar" :aria-valuenow="Math.round(progress * 100)" aria-valuemin="0" aria-valuemax="100">
        <div :style="{ width: progress * 100 + '%' }" />
      </div>
      <p v-if="state.phase === 'load'" class="muted small num">
        {{ duration(state.totals.elapsedSec) }} of {{ duration(state.totals.plannedSec) }}
      </p>
    </template>
  </div>
</template>

<style scoped>
.status {
  display: grid;
  gap: 10px;
}
.grade-row {
  display: flex;
  align-items: center;
  gap: 16px;
}
.grade {
  width: 64px;
  height: 64px;
  border-radius: 14px;
  display: grid;
  place-items: center;
  font-size: 34px;
  font-weight: 700;
  color: #fff;
  background: var(--critical);
}
.grade[data-grade='A'],
.grade[data-grade='B'] {
  background: var(--good);
}
.grade[data-grade='C'] {
  background: var(--warning);
  color: #0b0b0b;
}
.grade[data-grade='D'] {
  background: var(--serious);
  color: #0b0b0b;
}
.score {
  font-size: 26px;
  font-weight: 600;
}
.score span {
  font-size: 15px;
  font-weight: 400;
}
.sev {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.small {
  font-size: 13px;
  margin: 0;
}
.err {
  margin: 0;
  color: var(--critical-text);
}
.steps {
  list-style: none;
  padding: 0;
  margin: 0;
  display: grid;
  gap: 6px;
  font-size: 14px;
  color: var(--text-2);
}
.steps li {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 2px solid var(--axis);
}
.done {
  color: var(--text);
}
.done .dot {
  background: var(--good);
  border-color: var(--good);
}
.now {
  color: var(--text);
  font-weight: 600;
}
.now .dot {
  border-color: var(--accent);
  animation: pulse 1.2s ease-in-out infinite;
}
@keyframes pulse {
  50% {
    background: var(--accent);
  }
}
.bar {
  height: 8px;
  border-radius: 4px;
  background: var(--surface-2);
  overflow: hidden;
}
.bar div {
  height: 100%;
  background: var(--accent);
  border-radius: 4px;
  transition: width 0.4s;
}
</style>
