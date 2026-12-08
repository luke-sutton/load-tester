import type { LoadResults, Limits, PageStats, SafetyNote, StressStep, TestConfig, TimelinePoint } from '../shared/types.ts'
import { RateLimiter, sleep, timedFetch } from './http.ts'
import { histogram, latencyStats, percentile } from './stats.ts'

interface Sample {
  at: number // ms since start, when the response finished
  page: number
  status: number
  ttfb: number
  total: number
  bytes: number
  error?: string
}

export interface RunOptions {
  config: TestConfig
  pages: string[]
  limits: Limits
  /** Warm single-user response time, used to judge degradation under load. */
  baselineMs: number
  signal: AbortSignal
  onTick: (point: TimelinePoint, totals: { requests: number; errors: number; elapsedSec: number; plannedSec: number }) => void
  onSafety: (note: SafetyNote) => void
}

const WINDOW_SEC = 10
const isError = (s: Sample) => s.status === 0 || s.status >= 400

export function stressStepUsers(config: TestConfig): number[] {
  const steps: number[] = []
  for (let u = config.stressStartUsers; u < config.virtualUsers; u += Math.max(1, config.stressStepUsers)) steps.push(u)
  steps.push(config.virtualUsers)
  return steps
}

export function plannedSeconds(config: TestConfig): number {
  return config.mode === 'stress' ? stressStepUsers(config).length * config.durationSec : config.rampUpSec + config.durationSec
}

export async function runLoad(o: RunOptions): Promise<LoadResults> {
  const { config, pages, limits } = o
  const stopper = new AbortController()
  const signal = AbortSignal.any([o.signal, stopper.signal])
  const limiter = new RateLimiter(config.maxRps)
  const samples: Sample[] = []
  const timeline: TimelinePoint[] = []
  const startedAt = new Date()
  const t0 = performance.now()
  const elapsed = () => performance.now() - t0

  let stopReason: string | null = null
  const stop = (reason: string, level: SafetyNote['level'] = 'stop') => {
    if (stopReason) return
    stopReason = reason
    o.onSafety({ level, message: reason })
    stopper.abort()
  }

  // ----- How many users should be active right now -----
  const stress = config.mode === 'stress'
  const steps = stress ? stressStepUsers(config) : []
  const plannedSec = Math.min(plannedSeconds(config), limits.maxTotalSec)
  const desiredUsers = (sec: number): number => {
    if (stress) return steps[Math.min(steps.length - 1, Math.floor(sec / config.durationSec))]!
    if (config.rampUpSec <= 0 || sec >= config.rampUpSec) return config.virtualUsers
    return Math.max(1, Math.ceil((sec / config.rampUpSec) * config.virtualUsers))
  }

  // ----- Virtual users -----
  let active = 0
  let peakUsers = 0
  let sent = 0
  let target = desiredUsers(0)

  const virtualUser = async (id: number) => {
    active++
    peakUsers = Math.max(peakUsers, active)
    let n = id
    try {
      while (!signal.aborted && id < target) {
        await limiter.take(signal)
        if (signal.aborted || id >= target) break
        if (sent >= limits.maxTotalRequests) {
          stop(`Reached the safety cap of ${limits.maxTotalRequests.toLocaleString()} requests.`, 'warn')
          break
        }
        sent++
        const page = n++ % pages.length
        const r = await timedFetch(pages[page]!, { signal, timeoutMs: 30000 })
        if (r.error === 'Aborted') break // cut off by our own stop; not the site's fault
        samples.push({ at: elapsed(), page, status: r.status, ttfb: r.ttfbMs, total: r.totalMs, bytes: r.bytes, error: r.error })
        if (r.status === 429) stop('The site responded 429 (Too Many Requests), so the test stopped straight away.')
        if (r.status === 503 && r.headers.get('retry-after'))
          stop('The site responded 503 with Retry-After (it asked us to back off), so the test stopped.')
        if (config.thinkTimeMs > 0) await sleep(config.thinkTimeMs * (0.5 + Math.random()), signal)
      }
    } finally {
      active--
    }
  }

  const workers: Promise<void>[] = []
  let spawned = 0
  const syncUsers = () => {
    // The target only ever rises (ramp-up, stress steps), so new users just get added.
    target = desiredUsers(elapsed() / 1000)
    while (spawned < target) workers.push(virtualUser(spawned++))
  }

  // ----- Stress steps -----
  const stressSteps: StressStep[] = []
  let breakingPoint: StressStep | null = null

  const evaluateStep = (stepIdx: number) => {
    const from = stepIdx * config.durationSec * 1000
    const to = from + config.durationSec * 1000
    const s = samples.filter((x) => x.at >= from && x.at < to)
    const lat = s.map((x) => x.total).sort((a, b) => a - b)
    const errorRate = s.length ? s.filter(isError).length / s.length : 0
    const reference = Math.max(o.baselineMs, stressSteps[0]?.p95Ms ?? 0, 50)
    const p95 = Math.round(percentile(lat, 95))
    const step: StressStep = {
      users: steps[stepIdx]!,
      requests: s.length,
      rps: +(s.length / config.durationSec).toFixed(1),
      errorRate: +errorRate.toFixed(4),
      p50Ms: Math.round(percentile(lat, 50)),
      p95Ms: p95,
      healthy: errorRate < 0.05 && (stressSteps.length === 0 || p95 < reference * 3 + 300),
    }
    stressSteps.push(step)
    if (!step.healthy && !breakingPoint) {
      breakingPoint = step
      stop(
        `Breaking point found at ${step.users} users (p95 ${p95} ms, ${(errorRate * 100).toFixed(1)}% errors). Stopped so the site can recover.`,
        'warn',
      )
    }
  }

  // ----- Per-second ticks and the circuit breaker -----
  let lastIndex = 0
  let second = 0
  const tick = () => {
    second++
    const now = elapsed()
    const fresh = samples.slice(lastIndex)
    lastIndex = samples.length
    const lat = fresh.map((x) => x.total).sort((a, b) => a - b)
    const point: TimelinePoint = {
      second,
      activeUsers: active,
      requests: fresh.length,
      errors: fresh.filter(isError).length,
      avgMs: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : 0,
      p50Ms: Math.round(percentile(lat, 50)),
      p95Ms: Math.round(percentile(lat, 95)),
      bytes: fresh.reduce((n, x) => n + x.bytes, 0),
    }
    timeline.push(point)
    o.onTick(point, { requests: samples.length, errors: samples.filter(isError).length, elapsedSec: second, plannedSec })

    const recent = samples.filter((x) => x.at >= now - WINDOW_SEC * 1000)
    if (recent.length >= 10) {
      const errRate = recent.filter(isError).length / recent.length
      const p95 = percentile(recent.map((x) => x.total).sort((a, b) => a - b), 95)
      if (errRate > 0.25) stop(`Over ${Math.round(errRate * 100)}% of recent requests failed, so the test stopped to protect the site.`)
      else if (p95 > Math.max(8000, o.baselineMs * 10))
        stop(`Responses slowed to ${Math.round(p95)} ms (p95), far above normal, so the test stopped to protect the site.`)
    }

    if (stress && second % config.durationSec === 0) evaluateStep(second / config.durationSec - 1)
    if (second >= plannedSec) stopper.abort()
    else syncUsers()
  }

  syncUsers()
  while (!signal.aborted) {
    await sleep(Math.max(0, t0 + (second + 1) * 1000 - performance.now()), signal)
    if (signal.aborted) break
    tick()
  }
  await Promise.allSettled(workers)
  if (o.signal.aborted && !stopReason) {
    stopReason = typeof o.signal.reason === 'string' ? o.signal.reason : 'Stopped by you.'
    o.onSafety({ level: 'warn', message: stopReason })
  }

  // ----- Summarise -----
  const totalSec = Math.max(1, second)
  const errors = samples.filter(isError)
  const statusCodes: Record<string, number> = {}
  const errorKinds: Record<string, number> = {}
  for (const s of samples) {
    const key = s.status === 0 ? 'Network error' : String(s.status)
    statusCodes[key] = (statusCodes[key] ?? 0) + 1
    if (s.error) errorKinds[s.error] = (errorKinds[s.error] ?? 0) + 1
  }
  const pageStats: PageStats[] = pages.map((url, i) => {
    const s = samples.filter((x) => x.page === i)
    const lat = s.map((x) => x.total).sort((a, b) => a - b)
    return {
      url,
      requests: s.length,
      errors: s.filter(isError).length,
      avgMs: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : 0,
      p95Ms: Math.round(percentile(lat, 95)),
      avgBytes: s.length ? Math.round(s.reduce((n, x) => n + x.bytes, 0) / s.length) : 0,
    }
  })
  const ok = samples.filter((s) => s.status > 0)
  return {
    startedAt: startedAt.toISOString(),
    durationSec: totalSec,
    totalRequests: samples.length,
    totalErrors: errors.length,
    errorRate: samples.length ? errors.length / samples.length : 0,
    rps: +(samples.length / totalSec).toFixed(2),
    peakUsers,
    totalBytes: samples.reduce((n, x) => n + x.bytes, 0),
    latency: latencyStats(ok.map((s) => s.total)),
    ttfb: latencyStats(ok.map((s) => s.ttfb)),
    statusCodes,
    errorKinds,
    histogram: histogram(ok.map((s) => s.total)),
    timeline,
    pages: pageStats,
    stressSteps,
    breakingPoint,
    stoppedEarly: stopReason !== null,
    stopReason,
  }
}
