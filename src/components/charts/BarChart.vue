<script setup lang="ts">
import { computed, ref } from 'vue'
import { niceTicks, useWidth } from './useWidth.ts'

export interface BarSeries {
  name: string
  color: string
  values: number[]
}

/** Vertical bars; several series stack bottom-up in the order given. */
const props = withDefaults(
  defineProps<{
    labels: string[]
    series: BarSeries[]
    format: (n: number) => string
    height?: number
    /** Show only every n-th category label when there are many bars. */
    maxLabels?: number
  }>(),
  { height: 220, maxLabels: 12 },
)

const root = ref<HTMLElement | null>(null)
const width = useWidth(root)
const M = { top: 10, right: 12, bottom: 26, left: 48 }

const innerW = computed(() => width.value - M.left - M.right)
const innerH = computed(() => props.height - M.top - M.bottom)
const totals = computed(() => props.labels.map((_, i) => props.series.reduce((n, s) => n + (s.values[i] ?? 0), 0)))
const yTicks = computed(() => niceTicks(Math.max(0, ...totals.value)))
const yMax = computed(() => yTicks.value[yTicks.value.length - 1] || 1)
const sy = (v: number) => M.top + innerH.value - (v / yMax.value) * innerH.value

const slot = computed(() => innerW.value / Math.max(1, props.labels.length))
const gap = computed(() => (slot.value > 8 ? 2 : 0.5))
const barW = computed(() => Math.max(1, Math.min(48, slot.value - gap.value * 2)))
const labelEvery = computed(() => Math.max(1, Math.ceil(props.labels.length / props.maxLabels)))

/** Path for a bar segment; only the top segment of a stack gets rounded corners. */
function seg(x: number, y0: number, y1: number, w: number, rounded: boolean): string {
  const h = y0 - y1
  if (h <= 0) return ''
  const r = rounded ? Math.min(4, w / 2, h) : 0
  return `M${x},${y0}V${y1 + r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 + r}V${y0}Z`
}

const bars = computed(() =>
  props.labels.map((_, i) => {
    const x = M.left + i * slot.value + (slot.value - barW.value) / 2
    let acc = 0
    const vals = props.series.map((s) => s.values[i] ?? 0)
    const firstIdx = vals.findIndex((v) => v > 0)
    const topIdx = vals.findLastIndex((v) => v > 0)
    const segs = props.series.map((s, k) => {
      const v = vals[k]!
      const y0 = sy(acc)
      acc += v
      // 2px surface gap between stacked segments (1px taken from each side).
      const bottom = y0 - (k > firstIdx ? 1 : 0)
      const top = sy(acc) + (k < topIdx ? 1 : 0)
      return { d: v > 0 ? seg(x, bottom, top, barW.value, k === topIdx) : '', color: s.color }
    })
    return { x, segs }
  }),
)

const hover = ref<number | null>(null)
const tipX = computed(() => (hover.value == null ? 0 : M.left + (hover.value + 0.5) * slot.value))
</script>

<template>
  <div ref="root" class="chart">
    <div v-if="series.length > 1" class="legend">
      <span v-for="s in series" :key="s.name" class="key"><i :style="{ background: s.color }" />{{ s.name }}</span>
    </div>
    <div v-if="!labels.length" class="empty" :style="{ height: height + 'px' }">Waiting for data…</div>
    <div v-else class="plot">
      <svg :width="width" :height="height" role="img" :aria-label="series.map((s) => s.name).join(', ')" @pointerleave="hover = null">
        <g class="grid">
          <line v-for="t in yTicks" :key="t" :x1="M.left" :x2="M.left + innerW" :y1="sy(t)" :y2="sy(t)" />
        </g>
        <g class="ticks">
          <text v-for="t in yTicks" :key="t" :x="M.left - 8" :y="sy(t) + 4" text-anchor="end">{{ format(t) }}</text>
          <template v-for="(l, i) in labels" :key="'l' + i">
            <text v-if="i % labelEvery === 0" :x="M.left + (i + 0.5) * slot" :y="height - 8" text-anchor="middle">{{ l }}</text>
          </template>
        </g>
        <g v-for="(b, i) in bars" :key="i" :opacity="hover == null || hover === i ? 1 : 0.55">
          <path v-for="(s, k) in b.segs" :key="k" :d="s.d" :fill="s.color" />
        </g>
        <line class="baseline" :x1="M.left" :x2="M.left + innerW" :y1="sy(0)" :y2="sy(0)" />
        <!-- Hit targets span the full slot height, larger than the bars themselves. -->
        <rect
          v-for="(_, i) in labels"
          :key="'h' + i"
          :x="M.left + i * slot"
          :y="M.top"
          :width="slot"
          :height="innerH"
          fill="transparent"
          @pointerenter="hover = i"
        />
      </svg>
      <div
        v-if="hover != null"
        class="tooltip"
        :style="{ left: tipX + 'px', transform: tipX > width / 2 ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)' }"
      >
        <div class="tt-title">{{ labels[hover] }}</div>
        <div v-for="s in series" :key="s.name" class="tt-row">
          <i :style="{ background: s.color }" /><span>{{ s.name }}</span><b class="num">{{ format(s.values[hover] ?? 0) }}</b>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.chart {
  width: 100%;
}
.plot {
  position: relative;
}
svg {
  display: block;
}
.grid line {
  stroke: var(--grid);
}
.baseline {
  stroke: var(--axis);
}
.ticks text {
  fill: var(--text-2);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.legend {
  display: flex;
  gap: 14px;
  font-size: 12px;
  color: var(--text-2);
  margin-bottom: 6px;
}
.key {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.key i {
  width: 10px;
  height: 10px;
  border-radius: 3px;
}
.empty {
  display: grid;
  place-items: center;
  color: var(--text-2);
  font-size: 13px;
  background: var(--surface-2);
  border-radius: 8px;
}
.tooltip {
  position: absolute;
  top: 8px;
  pointer-events: none;
  background: var(--surface);
  border: 1px solid var(--border);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.12);
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 12px;
  white-space: nowrap;
  z-index: 2;
}
.tt-title {
  color: var(--text-2);
  margin-bottom: 2px;
}
.tt-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.tt-row i {
  width: 8px;
  height: 8px;
  border-radius: 2px;
}
.tt-row b {
  margin-left: auto;
  padding-left: 12px;
}
</style>
