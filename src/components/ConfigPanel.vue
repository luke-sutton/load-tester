<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import type { Limits, TestConfig, TestMode } from '../../shared/types.ts'

defineProps<{ running: boolean }>()
const emit = defineEmits<{ start: [config: TestConfig]; stop: [] }>()

// Gentle defaults: a light test unless you deliberately turn it up.
const config = reactive<TestConfig>({
  url: '',
  mode: 'load',
  virtualUsers: 5,
  durationSec: 30,
  rampUpSec: 10,
  thinkTimeMs: 1000,
  maxRps: 5,
  pagesToTest: 5,
  stressStartUsers: 5,
  stressStepUsers: 5,
  permissionConfirmed: false,
})

const limits = ref<Limits>({ maxUsers: 200, maxDurationSec: 600, maxRps: 200, maxPages: 50, maxTotalRequests: 100_000, maxTotalSec: 1800 })

const modes: { id: TestMode; name: string; text: string }[] = [
  { id: 'performance', name: 'Quick check', text: 'One visitor. Speed, caching, page weight and Umbraco checks. About 20–50 requests.' },
  { id: 'load', name: 'Load test', text: 'Several users browsing at once, to see how response times hold up.' },
  { id: 'stress', name: 'Stress test', text: 'Adds users in steps until the site slows, then stops.' },
]

onMounted(async () => {
  try {
    const res = await fetch('/api/limits')
    if (res.ok) limits.value = await res.json()
  } catch {
    /* server not up yet; the defaults above match it */
  }
})

const canGo = computed(() => Boolean(config.url) && config.permissionConfirmed)

const plannedSec = computed(() => {
  if (config.mode === 'performance') return 0
  if (config.mode === 'stress') {
    const steps = Math.ceil(Math.max(0, config.virtualUsers - config.stressStartUsers) / Math.max(1, config.stressStepUsers)) + 1
    return steps * config.durationSec
  }
  return config.rampUpSec + config.durationSec
})
const estimate = computed(() => {
  const perUser = 1 / (config.thinkTimeMs / 1000 + 0.3)
  const rps = Math.min(config.maxRps, config.virtualUsers * perUser)
  return Math.min(limits.value.maxTotalRequests, Math.round(rps * Math.min(plannedSec.value, limits.value.maxTotalSec)))
})

function go() {
  emit('start', { ...config })
}
</script>

<template>
  <form class="config" @submit.prevent="go">
    <div class="url-row">
      <label class="sr" for="url">Website address</label>
      <input
        id="url"
        v-model.trim="config.url"
        type="text"
        inputmode="url"
        autocomplete="url"
        placeholder="https://www.your-site.com"
        :disabled="running"
        required
      />
      <button v-if="!running" class="btn btn-primary go" type="submit" :disabled="!canGo">Go</button>
      <button v-else class="btn btn-danger go" type="button" @click="emit('stop')">Stop</button>
    </div>

    <fieldset class="modes" :disabled="running">
      <legend class="sr">Test type</legend>
      <label v-for="m in modes" :key="m.id" class="mode" :class="{ active: config.mode === m.id }">
        <input v-model="config.mode" type="radio" name="mode" :value="m.id" />
        <strong>{{ m.name }}</strong>
        <span>{{ m.text }}</span>
      </label>
    </fieldset>

    <fieldset v-if="config.mode !== 'performance'" class="fields" :disabled="running">
      <legend class="sr">Settings</legend>
      <label class="field">
        <span>{{ config.mode === 'stress' ? 'Maximum users' : 'Concurrent users' }}</span>
        <input v-model.number="config.virtualUsers" type="range" min="1" :max="limits.maxUsers" />
        <output class="num">{{ config.virtualUsers }}</output>
      </label>
      <label class="field">
        <span>{{ config.mode === 'stress' ? 'Seconds per step' : 'Duration (seconds)' }}</span>
        <input v-model.number="config.durationSec" type="range" min="5" :max="limits.maxDurationSec" step="5" />
        <output class="num">{{ config.durationSec }}s</output>
      </label>
      <template v-if="config.mode === 'stress'">
        <label class="field">
          <span>Starting users</span>
          <input v-model.number="config.stressStartUsers" type="range" min="1" :max="config.virtualUsers" />
          <output class="num">{{ config.stressStartUsers }}</output>
        </label>
        <label class="field">
          <span>Users added per step</span>
          <input v-model.number="config.stressStepUsers" type="range" min="1" :max="Math.max(1, Math.ceil(config.virtualUsers / 2))" />
          <output class="num">{{ config.stressStepUsers }}</output>
        </label>
      </template>
      <label v-else class="field">
        <span>Ramp-up (seconds)</span>
        <input v-model.number="config.rampUpSec" type="range" min="0" :max="Math.min(120, config.durationSec)" />
        <output class="num">{{ config.rampUpSec }}s</output>
      </label>
      <label class="field">
        <span>Max requests per second</span>
        <input v-model.number="config.maxRps" type="range" min="1" :max="limits.maxRps" />
        <output class="num">{{ config.maxRps }}</output>
      </label>
      <label class="field">
        <span>Pause between pages (think time)</span>
        <input v-model.number="config.thinkTimeMs" type="range" min="0" max="5000" step="250" />
        <output class="num">{{ (config.thinkTimeMs / 1000).toFixed(2) }}s</output>
      </label>
      <label class="field">
        <span>Pages to test</span>
        <input v-model.number="config.pagesToTest" type="range" min="1" :max="limits.maxPages" />
        <output class="num">{{ config.pagesToTest }}</output>
      </label>
      <p class="estimate muted">
        About <b class="num">{{ Math.min(plannedSec, limits.maxTotalSec) }}s</b> of traffic, up to <b class="num">~{{ estimate.toLocaleString() }}</b> requests (plus ~20–50 for the page analysis).
      </p>
    </fieldset>

    <label class="consent">
      <input v-model="config.permissionConfirmed" type="checkbox" :disabled="running" />
      <span>I have permission to test this website.</span>
    </label>
  </form>
</template>

<style scoped>
.config {
  display: grid;
  gap: 14px;
}
.url-row {
  display: flex;
  gap: 10px;
}
.url-row input {
  flex: 1;
  min-width: 0;
  font-size: 17px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--surface);
}
.go {
  font-size: 16px;
  padding: 0 28px;
  border-radius: 10px;
}
fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.modes {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
}
.mode {
  display: grid;
  gap: 2px;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
  cursor: pointer;
  background: var(--surface);
  font-size: 13px;
}
.mode span {
  color: var(--text-2);
}
.mode input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}
.mode.active {
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent);
}
.mode:has(input:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 10px 24px;
}
.field {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 2px 10px;
  font-size: 13px;
}
.field span {
  grid-column: 1 / -1;
  color: var(--text-2);
}
.field input {
  width: 100%;
  accent-color: var(--accent);
}
.field output {
  min-width: 48px;
  text-align: right;
  font-weight: 600;
}
.estimate {
  grid-column: 1 / -1;
  margin: 0;
  font-size: 13px;
}
.consent {
  display: flex;
  gap: 8px;
  align-items: baseline;
  font-size: 14px;
}
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
@media (max-width: 720px) {
  .modes {
    grid-template-columns: 1fr;
  }
}
</style>
