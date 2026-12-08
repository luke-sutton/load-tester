<script setup lang="ts">
import { computed, ref } from 'vue'
import { niceTicks, useWidth } from './useWidth.ts'

export interface LineSeries {
  name: string
  color: string
  values: number[]
}

const props = withDefaults(
  defineProps<{
    x: number[]
    series: LineSeries[]
    format: (n: number) => string
    xFormat?: (n: number) => string
    height?: number
    step?: boolean
  }>(),
  { height: 220, step: false, xFormat: (n: number) => `${n}s` },
)

const root = ref<HTMLElement | null>(null)
const width = useWidth(root)
const M = { top: 10, right: 60, bottom: 24, left: 56 }

const innerW = computed(() => width.value - M.left - M.right)
const innerH = computed(() => props.height - M.top - M.bottom)
const yTicks = computed(() => niceTicks(Math.max(0, ...props.series.flatMap((s) => s.values))))
const yMax = computed(() => yTicks.value[yTicks.value.length - 1] || 1)
const xMin = computed(() => props.x[0] ?? 0)
const xMax = computed(() => Math.max(xMin.value + 1, props.x[props.x.length - 1] ?? 1))

const sx = (v: number) => M.left + ((v - xMin.value) / (xMax.value - xMin.value)) * innerW.value
const sy = (v: number) => M.top + innerH.value - (v / yMax.value) * innerH.value

const xTicks = computed(() => {
  const span = xMax.value - xMin.value
  const target = Math.max(2, Math.floor(innerW.value / 90))
  const step = niceTicks(span, target)[1] ?? span
  const out: number[] = []
  for (let v = Math.ceil(xMin.value / step) * step; v <= xMax.value; v += step) out.push(v)
  return out
})

const paths = computed(() =>
  props.series.map((s) => {
    let d = ''
    s.values.forEach((v, i) => {
      const X = sx(props.x[i] ?? i)
      const Y = sy(v)
      if (i === 0) d += `M${X},${Y}`
      else if (props.step) d += `H${X}V${Y}`
      else d += `L${X},${Y}`
    })
    return d
  }),
)

// Direct labels at line ends, nudged apart so they don't collide.
const endLabels = computed(() => {
  const labels = props.series.map((s, i) => ({ i, name: s.name, y: sy(s.values[s.values.length - 1] ?? 0) }))
  labels.sort((a, b) => a.y - b.y)
  for (let k = 1; k < labels.length; k++) {
    if (labels[k]!.y - labels[k - 1]!.y < 14) labels[k]!.y = labels[k - 1]!.y + 14
  }
  return labels
})

const hover = ref<number | null>(null)
function onMove(ev: PointerEvent) {
  if (!props.x.length) return
  const rect = (ev.currentTarget as SVGElement).getBoundingClientRect()
  const px = ev.clientX - rect.left
  const xv = xMin.value + ((px - M.left) / innerW.value) * (xMax.value - xMin.value)
  let best = 0
  props.x.forEach((v, i) => {
    if (Math.abs(v - xv) < Math.abs((props.x[best] ?? 0) - xv)) best = i
  })
  hover.value = best
}
const tipLeft = computed(() => (hover.value == null ? 0 : sx(props.x[hover.value] ?? 0)))
</script>

<template>
  <div ref="root" class="chart">
    <div v-if="series.length > 1" class="legend">
      <span v-for="s in series" :key="s.name" class="key"><i :style="{ background: s.color }" />{{ s.name }}</span>
    </div>
    <div v-if="!x.length" class="empty" :style="{ height: height + 'px' }">Waiting for data…</div>
    <div v-else class="plot">
      <svg
        :width="width"
        :height="height"
        role="img"
        :aria-label="series.map((s) => s.name).join(', ') + ' over time'"
        @pointermove="onMove"
        @pointerleave="hover = null"
      >
        <g class="grid">
          <line v-for="t in yTicks" :key="t" :x1="M.left" :x2="M.left + innerW" :y1="sy(t)" :y2="sy(t)" />
        </g>
        <line class="baseline" :x1="M.left" :x2="M.left + innerW" :y1="sy(0)" :y2="sy(0)" />
        <g class="ticks">
          <text v-for="t in yTicks" :key="t" :x="M.left - 8" :y="sy(t) + 4" text-anchor="end">{{ format(t) }}</text>
          <text v-for="t in xTicks" :key="'x' + t" :x="sx(t)" :y="height - 6" text-anchor="middle">{{ xFormat(t) }}</text>
        </g>
        <path v-for="(d, i) in paths" :key="i" :d="d" fill="none" :stroke="series[i]!.color" stroke-width="2" stroke-linejoin="round" />
        <g v-if="series.length > 1 && series.length <= 4" class="ticks">
          <text v-for="l in endLabels" :key="l.i" :x="M.left + innerW + 6" :y="l.y + 4">{{ l.name }}</text>
        </g>
        <g v-if="hover != null">
          <line class="crosshair" :x1="tipLeft" :x2="tipLeft" :y1="M.top" :y2="M.top + innerH" />
          <circle
            v-for="s in series"
            :key="s.name"
            :cx="tipLeft"
            :cy="sy(s.values[hover] ?? 0)"
            r="4"
            :fill="s.color"
            stroke="var(--surface)"
            stroke-width="2"
          />
        </g>
      </svg>
      <div
        v-if="hover != null"
        class="tooltip"
        :style="{ left: tipLeft + 'px', transform: tipLeft > width / 2 ? 'translateX(calc(-100% - 12px))' : 'translateX(12px)' }"
      >
        <div class="tt-title">{{ xFormat(x[hover] ?? 0) }}</div>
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
  position: relative;
}
.plot {
  position: relative;
}
svg {
  display: block;
  touch-action: none;
}
.grid line {
  stroke: var(--grid);
  stroke-width: 1;
}
.baseline {
  stroke: var(--axis);
}
.ticks text {
  fill: var(--text-2);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.crosshair {
  stroke: var(--axis);
  stroke-dasharray: 3 3;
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
  width: 14px;
  height: 3px;
  border-radius: 2px;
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
  border-radius: 50%;
}
.tt-row b {
  margin-left: auto;
  padding-left: 12px;
  font-weight: 600;
}
</style>
