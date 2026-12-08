// The load engine runs in resumable chunks of a few seconds, so it works inside short-lived
// serverless functions. All progress lives in LoadState, which is saved between chunks.
import type { LoadResults, Limits, PageStats, SafetyNote, StressStep, TestConfig, TimelinePoint } from '../shared/types.ts'
import { RateLimiter, sleep, timedFetch } from './http.ts'
import { histogram, latencyStats, percentile } from './stats.ts'

/** Raw samples stored column by column to keep the saved state compact. */
export interface Samples {
  at: number[] // ms since the test started (test time, not wall time)
  page: number[]
  status: number[]
  total: number[]
  ttfb: number[]
  bytes: number[]
}

export interface LoadState {
  startedAt: string
  plannedSec: number
  /** Whole seconds of test time completed so far. */
  elapsedSec: number
  sent: number
  peakUsers: number
  samples: Samples
  errorKinds: Record<string, number>
  timeline: TimelinePoint[]
  stressSteps: StressStep[]
  breakingPoint: StressStep | null
  stopReason: string | null
  finished: boolean
}

export interface ChunkOptions {
  config: TestConfig
  pages: string[]
  limits: Limits
  /** Warm single-user response time, used to judge degradation under load. */
  baselineMs: number
  /** How many seconds of test time this chunk may run. */
  budgetSec: number
  isStopRequested: () => Promise<boolean>
  onTick: (point: TimelinePoint, totals: { requests: number; errors: number; elapsedSec: number; plannedSec: number }) => void
  onSafety: (note: SafetyNote) => void
}

const WINDOW_SEC = 10
/** Requests still running when a chunk ends are waited on this long before being cut off. */
const GRACE_MS = 1500
/** A request cut off at a chunk boundary counts as a timeout only if it had already taken this long. */
const SLOW_CUTOFF_MS = 5000

const isErr = (status: number) => status === 0 || status >= 400

export function stressStepUsers(config: TestConfig): number[] {
  const steps: number[] = []
  for (let u = config.stressStartUsers; u < config.virtualUsers; u += Math.max(1, config.stressStepUsers)) steps.push(u)
  steps.push(config.virtualUsers)
  return steps
}

export function newLoadState(config: TestConfig, limits: Limits): LoadState {
  return {
    startedAt: new Date().toISOString(),
    plannedSec: Math.min(plannedSeconds(config), limits.maxTotalSec),
    elapsedSec: 0,
    sent: 0,
    peakUsers: 0,
    samples: { at: [], page: [], status: [], total: [], ttfb: [], bytes: [] },
    errorKinds: {},
    timeline: [],
    stressSteps: [],
    breakingPoint: null,
    stopReason: null,
    finished: false,
  }
}

/** Run up to `budgetSec` seconds of the test, updating `state` in place. */
export async function runChunk(state: LoadState, o: ChunkOptions): Promise<void> {
  const { config, pages, limits } = o
  if (state.finished) return
  const stopper = new AbortController()
  const signal = stopper.signal
  const limiter = new RateLimiter(config.maxRps)
  const s = state.samples
  const chunkStartSec = state.elapsedSec
  const chunkEndSec = Math.min(state.plannedSec, chunkStartSec + Math.max(1, Math.floor(o.budgetSec)))
  const t0 = performance.now()
  const testMs = () => chunkStartSec * 1000 + (performance.now() - t0)

  const stop = (reason: string, level: SafetyNote['level'] = 'stop') => {
    if (state.stopReason) return
    state.stopReason = reason
    o.onSafety({ level, message: reason })
    stopper.abort()
  }

  const stress = config.mode === 'stress'
  const steps = stress ? stressStepUsers(config) : []
  const desiredUsers = (sec: number): number => {
    if (stress) return steps[Math.min(steps.length - 1, Math.floor(sec / config.durationSec))]!
    if (config.rampUpSec <= 0 || sec >= config.rampUpSec) return config.virtualUsers
    return Math.max(1, Math.ceil((sec / config.rampUpSec) * config.virtualUsers))
  }

  // ----- Virtual users -----
  let active = 0
  let target = desiredUsers(chunkStartSec)
  let accepting = true
  const inFlight = new Map<number, { started: number; page: number; controller: AbortController }>()
  let reqId = 0

  const record = (at: number, page: number, status: number, total: number, ttfb: number, bytes: number, error?: string) => {
    s.at.push(Math.round(at))
    s.page.push(page)
    s.status.push(status)
    s.total.push(Math.round(total))
    s.ttfb.push(Math.round(ttfb))
    s.bytes.push(bytes)
    if (error) state.errorKinds[error] = (state.errorKinds[error] ?? 0) + 1
  }

  const virtualUser = async (id: number) => {
    active++
    state.peakUsers = Math.max(state.peakUsers, active)
    let n = id + state.sent
    try {
      while (accepting && !signal.aborted && id < target) {
        await limiter.take(signal)
        if (!accepting || signal.aborted || id >= target) break
        if (state.sent >= limits.maxTotalRequests) {
          stop(`Reached the safety cap of ${limits.maxTotalRequests.toLocaleString()} requests.`, 'warn')
          break
        }
        state.sent++
        const page = n++ % pages.length
        const myId = ++reqId
        const controller = new AbortController()
        inFlight.set(myId, { started: testMs(), page, controller })
        const r = await timedFetch(pages[page]!, { signal: controller.signal, timeoutMs: 30000 })
        inFlight.delete(myId)
        if (r.error === 'Aborted') break // cut off at the chunk boundary; handled below
        record(testMs(), page, r.status, r.totalMs, r.ttfbMs, r.bytes, r.error)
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
  const syncUsers = (sec: number) => {
    target = desiredUsers(sec)
    while (spawned < target) workers.push(virtualUser(spawned++))
  }

  // ----- Stress steps -----
  const evaluateStep = (stepIdx: number) => {
    const from = stepIdx * config.durationSec * 1000
    const to = from + config.durationSec * 1000
    const lat: number[] = []
    let errs = 0
    for (let i = 0; i < s.at.length; i++) {
      if (s.at[i]! < from || s.at[i]! >= to) continue
      lat.push(s.total[i]!)
      if (isErr(s.status[i]!)) errs++
    }
    lat.sort((a, b) => a - b)
    const errorRate = lat.length ? errs / lat.length : 0
    const reference = Math.max(o.baselineMs, state.stressSteps[0]?.p95Ms ?? 0, 50)
    const p95 = Math.round(percentile(lat, 95))
    const step: StressStep = {
      users: steps[stepIdx]!,
      requests: lat.length,
      rps: +(lat.length / config.durationSec).toFixed(1),
      errorRate: +errorRate.toFixed(4),
      p50Ms: Math.round(percentile(lat, 50)),
      p95Ms: p95,
      healthy: errorRate < 0.05 && (state.stressSteps.length === 0 || p95 < reference * 3 + 300),
    }
    state.stressSteps.push(step)
    if (!step.healthy && !state.breakingPoint) {
      state.breakingPoint = step
      stop(
        `Breaking point found at ${step.users} users (p95 ${p95} ms, ${(errorRate * 100).toFixed(1)}% errors). Stopped so the site can recover.`,
        'warn',
      )
    }
  }

  // ----- Per-second ticks -----
  let lastIndex = s.at.length
  const tick = async (second: number) => {
    const lat: number[] = []
    let errs = 0
    let bytes = 0
    for (let i = lastIndex; i < s.at.length; i++) {
      lat.push(s.total[i]!)
      if (isErr(s.status[i]!)) errs++
      bytes += s.bytes[i]!
    }
    lastIndex = s.at.length
    lat.sort((a, b) => a - b)
    const point: TimelinePoint = {
      second,
      activeUsers: active,
      requests: lat.length,
      errors: errs,
      avgMs: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : 0,
      p50Ms: Math.round(percentile(lat, 50)),
      p95Ms: Math.round(percentile(lat, 95)),
      bytes,
    }
    state.timeline.push(point)
    state.elapsedSec = second
    let totalErrs = 0
    for (const st of s.status) if (isErr(st)) totalErrs++
    o.onTick(point, { requests: s.at.length, errors: totalErrs, elapsedSec: second, plannedSec: state.plannedSec })

    // Circuit breaker on the last few seconds.
    const since = second * 1000 - WINDOW_SEC * 1000
    const recent: number[] = []
    let recentErrs = 0
    for (let i = s.at.length - 1; i >= 0 && s.at[i]! >= since; i--) {
      recent.push(s.total[i]!)
      if (isErr(s.status[i]!)) recentErrs++
    }
    if (recent.length >= 10) {
      const errRate = recentErrs / recent.length
      const p95 = percentile(recent.sort((a, b) => a - b), 95)
      if (errRate > 0.25) stop(`Over ${Math.round(errRate * 100)}% of recent requests failed, so the test stopped to protect the site.`)
      else if (p95 > Math.max(8000, o.baselineMs * 10))
        stop(`Responses slowed to ${Math.round(p95)} ms (p95), far above normal, so the test stopped to protect the site.`)
    }
    if (stress && second % config.durationSec === 0) evaluateStep(second / config.durationSec - 1)
    if (await o.isStopRequested()) stop('Stopped by you.', 'warn')
  }

  syncUsers(chunkStartSec)
  for (let second = chunkStartSec + 1; second <= chunkEndSec && !signal.aborted; second++) {
    const due = t0 + (second - chunkStartSec) * 1000
    await sleep(Math.max(0, due - performance.now()), signal)
    if (signal.aborted) break
    await tick(second)
    if (!signal.aborted && second < chunkEndSec) syncUsers(second)
  }

  // ----- End of chunk: let in-flight requests finish briefly, then cut them off -----
  accepting = false
  if (!signal.aborted) stopper.abort() // wakes users waiting on the limiter or thinking
  const graceEnd = performance.now() + GRACE_MS
  while (inFlight.size && performance.now() < graceEnd) await sleep(50)
  for (const r of inFlight.values()) {
    const took = testMs() - r.started
    if (took >= SLOW_CUTOFF_MS) record(testMs(), r.page, 0, took, took, 0, 'Timeout')
    r.controller.abort()
  }
  await Promise.allSettled(workers)

  if (state.stopReason || state.elapsedSec >= state.plannedSec) state.finished = true
}

export function plannedSeconds(config: TestConfig): number {
  return config.mode === 'stress' ? stressStepUsers(config).length * config.durationSec : config.rampUpSec + config.durationSec
}

export function summarise(state: LoadState, pages: string[]): LoadResults {
  const s = state.samples
  const n = s.at.length
  const totalSec = Math.max(1, state.elapsedSec)
  const statusCodes: Record<string, number> = {}
  const ok: number[] = []
  const okTtfb: number[] = []
  let errors = 0
  let totalBytes = 0
  for (let i = 0; i < n; i++) {
    const st = s.status[i]!
    const key = st === 0 ? 'Network error' : String(st)
    statusCodes[key] = (statusCodes[key] ?? 0) + 1
    if (isErr(st)) errors++
    if (st > 0) {
      ok.push(s.total[i]!)
      okTtfb.push(s.ttfb[i]!)
    }
    totalBytes += s.bytes[i]!
  }
  const pageStats: PageStats[] = pages.map((url, p) => {
    const lat: number[] = []
    let errs = 0
    let bytes = 0
    for (let i = 0; i < n; i++) {
      if (s.page[i] !== p) continue
      lat.push(s.total[i]!)
      bytes += s.bytes[i]!
      if (isErr(s.status[i]!)) errs++
    }
    lat.sort((a, b) => a - b)
    return {
      url,
      requests: lat.length,
      errors: errs,
      avgMs: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : 0,
      p95Ms: Math.round(percentile(lat, 95)),
      avgBytes: lat.length ? Math.round(bytes / lat.length) : 0,
    }
  })
  return {
    startedAt: state.startedAt,
    durationSec: totalSec,
    totalRequests: n,
    totalErrors: errors,
    errorRate: n ? errors / n : 0,
    rps: +(n / totalSec).toFixed(2),
    peakUsers: state.peakUsers,
    totalBytes,
    latency: latencyStats(ok),
    ttfb: latencyStats(okTtfb),
    statusCodes,
    errorKinds: state.errorKinds,
    histogram: histogram(ok),
    timeline: state.timeline,
    pages: pageStats,
    stressSteps: state.stressSteps,
    breakingPoint: state.breakingPoint,
    stoppedEarly: state.stopReason !== null,
    stopReason: state.stopReason,
  }
}
