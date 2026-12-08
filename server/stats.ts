import type { LatencyStats } from '../shared/types.ts'

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]!
}

export function latencyStats(values: number[]): LatencyStats {
  const s = [...values].sort((a, b) => a - b)
  const sum = s.reduce((a, b) => a + b, 0)
  const r = (n: number) => Math.round(n)
  return {
    count: s.length,
    min: r(s[0] ?? 0),
    avg: r(s.length ? sum / s.length : 0),
    p50: r(percentile(s, 50)),
    p90: r(percentile(s, 90)),
    p95: r(percentile(s, 95)),
    p99: r(percentile(s, 99)),
    max: r(s[s.length - 1] ?? 0),
  }
}

const BUCKETS = [0, 100, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000]

export function histogram(values: number[]): { fromMs: number; toMs: number; count: number }[] {
  const out = BUCKETS.map((from, i) => ({ fromMs: from, toMs: BUCKETS[i + 1] ?? Infinity, count: 0 }))
  for (const v of values) {
    const bucket = out.findLast((b) => v >= b.fromMs)
    if (bucket) bucket.count++
  }
  // Drop empty buckets at the slow end so the chart isn't mostly blank.
  while (out.length > 1 && out[out.length - 1]!.count === 0) out.pop()
  return out.map((b) => ({ ...b, toMs: Number.isFinite(b.toMs) ? b.toMs : -1 }))
}
