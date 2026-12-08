<script setup lang="ts">
import { computed } from 'vue'
import type { RunState } from '../composables/useTestRun.ts'
import { bytes, ms, pct } from '../format.ts'
import BarChart from './charts/BarChart.vue'
import LineChart from './charts/LineChart.vue'
import Widget from './Widget.vue'
import AssetsPanel from './widgets/AssetsPanel.vue'
import PageAnalysisPanel from './widgets/PageAnalysisPanel.vue'
import PagesTable from './widgets/PagesTable.vue'
import Recommendations from './widgets/Recommendations.vue'
import SafetyLog from './widgets/SafetyLog.vue'
import StatTiles from './widgets/StatTiles.vue'
import StatusCard from './widgets/StatusCard.vue'
import StatusCodes from './widgets/StatusCodes.vue'
import UmbracoPanel from './widgets/UmbracoPanel.vue'

const props = defineProps<{ state: RunState; mode: string }>()

const report = computed(() => props.state.report)
const load = computed(() => report.value?.load ?? null)
const analysis = computed(() => props.state.analysis)
const hasTraffic = computed(() => props.mode !== 'performance' && (props.state.timeline.length > 0 || props.state.phase === 'load' || !!load.value))

const timeline = computed(() => props.state.timeline)
const xs = computed(() => timeline.value.map((p) => p.second))
const sec = (n: number) => `${n}s`
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0

const tiles = computed(() => {
  const out: { label: string; value: string; note?: string; tone?: 'good' | 'bad' }[] = []
  const a = analysis.value
  if (hasTraffic.value) {
    const l = load.value
    const t = props.state.totals
    const recent = timeline.value.slice(-5).filter((p) => p.requests)
    const liveAvg = recent.length ? Math.round(recent.reduce((n, p) => n + p.avgMs * p.requests, 0) / recent.reduce((n, p) => n + p.requests, 0)) : 0
    const errRate = l ? l.errorRate : t.requests ? t.errors / t.requests : 0
    out.push(
      { label: 'Average response', value: ms(l ? l.latency.avg : liveAvg), note: l ? `median ${ms(l.latency.p50)}` : 'last 5 seconds' },
      { label: '95th percentile', value: ms(l ? l.latency.p95 : Math.max(0, ...recent.map((p) => p.p95Ms))), note: l ? `p99 ${ms(l.latency.p99)}` : 'last 5 seconds' },
      { label: 'Throughput', value: `${l ? l.rps : (recent.reduce((n, p) => n + p.requests, 0) / Math.max(1, recent.length)).toFixed(1)}/s`, note: 'requests per second' },
      { label: 'Error rate', value: pct(errRate), tone: errRate > 0.01 ? 'bad' : 'good', note: `${(l?.totalErrors ?? t.errors).toLocaleString()} failed` },
      { label: 'Requests', value: (l?.totalRequests ?? t.requests).toLocaleString(), note: l ? `over ${l.durationSec}s` : undefined },
      { label: 'Peak users', value: String(l?.peakUsers ?? timeline.value[timeline.value.length - 1]?.activeUsers ?? 0) },
    )
  }
  if (a) {
    out.push(
      { label: 'First byte', value: ms(a.ttfbWarmMs.length ? median(a.ttfbWarmMs) : a.ttfbColdMs), note: `first visit ${ms(a.ttfbColdMs)}` },
      { label: 'Page weight', value: bytes(a.htmlBytes + a.assetsTotalBytes), note: `${a.assets.length + 1} files` },
    )
    if (!hasTraffic.value)
      out.push(
        { label: 'HTML size', value: bytes(a.htmlBytes), note: a.compression ? `${a.compression} compressed` : 'not compressed', tone: a.compression ? undefined : 'bad' },
        { label: 'Protocol', value: a.protocol.replace(' (no TLS)', '') },
      )
  }
  return out
})

const latencySeries = computed(() => [
  { name: 'Median', color: 'var(--series-1)', values: timeline.value.map((p) => p.p50Ms) },
  { name: 'p95', color: 'var(--series-2)', values: timeline.value.map((p) => p.p95Ms) },
])
const throughputSeries = computed(() => [
  { name: 'Successful', color: 'var(--series-1)', values: timeline.value.map((p) => p.requests - p.errors) },
  { name: 'Failed', color: 'var(--critical)', values: timeline.value.map((p) => p.errors) },
])
const usersSeries = computed(() => [{ name: 'Active users', color: 'var(--series-3)', values: timeline.value.map((p) => p.activeUsers) }])

const histLabels = computed(() => (load.value?.histogram ?? []).map((b) => (b.toMs < 0 ? `${b.fromMs}+` : `${b.fromMs < 1000 ? b.fromMs : b.fromMs / 1000 + 's'}`)))
const histSeries = computed(() => [{ name: 'Requests', color: 'var(--series-1)', values: (load.value?.histogram ?? []).map((b) => b.count) }])

const steps = computed(() => load.value?.stressSteps ?? [])
const stepSeries = computed(() => [
  { name: 'Median', color: 'var(--series-1)', values: steps.value.map((s) => s.p50Ms) },
  { name: 'p95', color: 'var(--series-2)', values: steps.value.map((s) => s.p95Ms) },
])
</script>

<template>
  <div class="grid">
    <Widget title="Status" :span="3">
      <StatusCard :state="state" />
    </Widget>

    <Widget title="Key numbers" :subtitle="report ? 'Final results' : 'Updating live'" :span="9">
      <StatTiles v-if="tiles.length" :tiles="tiles" />
      <p v-else class="muted">Numbers appear once the page analysis finishes.</p>
    </Widget>

    <Widget title="Recommendations" subtitle="Highest impact first. Open each for details." :span="8">
      <Recommendations v-if="report" :findings="report.findings.filter((f) => f.id !== 'umbraco-detected')" />
      <p v-else class="muted">Recommendations appear when the test finishes.</p>
    </Widget>

    <Widget title="Umbraco insights" :span="4">
      <UmbracoPanel v-if="state.umbraco" :info="state.umbraco" />
      <p v-else class="muted">Checking after the page analysis…</p>
    </Widget>

    <template v-if="hasTraffic">
      <Widget title="Response time" subtitle="Median and 95th percentile, per second" :span="8">
        <LineChart :x="xs" :series="latencySeries" :format="ms" :x-format="sec" />
      </Widget>
      <Widget title="Response time spread" subtitle="How many requests took how long (ms)" :span="4">
        <BarChart v-if="load" :labels="histLabels" :series="histSeries" :format="(n) => n.toLocaleString()" />
        <p v-else class="muted">Shown when the test finishes.</p>
      </Widget>

      <Widget title="Throughput" subtitle="Completed requests per second" :span="8">
        <BarChart :labels="xs.map(sec)" :series="throughputSeries" :format="(n) => String(Math.round(n))" />
      </Widget>
      <Widget title="Active users" subtitle="Simulated visitors over time" :span="4">
        <LineChart :x="xs" :series="usersSeries" :format="(n) => String(Math.round(n))" :x-format="sec" step />
      </Widget>

      <Widget v-if="steps.length" title="Stress steps" subtitle="Response time as users were added" :span="12">
        <div class="stress">
          <LineChart :x="steps.map((s) => s.users)" :series="stepSeries" :format="ms" :x-format="(n) => `${n} users`" />
          <table>
            <thead>
              <tr>
                <th class="r">Users</th>
                <th class="r">Req/s</th>
                <th class="r">Median</th>
                <th class="r">p95</th>
                <th class="r">Errors</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="s in steps" :key="s.users">
                <td class="r">{{ s.users }}</td>
                <td class="r">{{ s.rps }}</td>
                <td class="r">{{ ms(s.p50Ms) }}</td>
                <td class="r">{{ ms(s.p95Ms) }}</td>
                <td class="r">{{ pct(s.errorRate) }}</td>
                <td>
                  <span v-if="s.healthy" class="badge badge-good">Healthy</span>
                  <span v-else class="badge badge-high">Breaking point</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </Widget>

      <Widget title="Pages under load" subtitle="Slowest first" :span="8">
        <PagesTable v-if="load" :pages="load.pages" />
        <ul v-else-if="state.pages.length" class="plain">
          <li v-for="p in state.pages" :key="p"><code>{{ p }}</code></li>
        </ul>
        <p v-else class="muted">Finding pages…</p>
      </Widget>
      <Widget title="Response codes" :span="4">
        <StatusCodes v-if="load" :codes="load.statusCodes" />
        <p v-else class="muted">Shown when the test finishes.</p>
      </Widget>
    </template>

    <Widget title="Page analysis" subtitle="Single visitor, no load" :span="5">
      <PageAnalysisPanel v-if="analysis" :a="analysis" />
      <p v-else class="muted">Analysing…</p>
    </Widget>
    <Widget title="Page assets" subtitle="Files the page downloads" :span="7">
      <AssetsPanel v-if="analysis" :a="analysis" />
      <p v-else class="muted">Analysing…</p>
    </Widget>

    <Widget title="Safety log" subtitle="Limits applied and automatic decisions" :span="12">
      <SafetyLog :notes="state.safety" />
    </Widget>
  </div>
</template>

<style scoped>
.grid {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 16px;
  align-items: start;
}
.stress {
  display: grid;
  grid-template-columns: 3fr 2fr;
  gap: 24px;
  align-items: start;
}
.plain {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 4px;
  font-size: 13px;
}
@media (max-width: 960px) {
  .stress {
    grid-template-columns: 1fr;
  }
}
</style>
