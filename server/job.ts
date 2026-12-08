// A test is a job that advances in short steps (a few seconds each), saving its state in between.
// The browser asks for the next step until the job is done. This fits within the time limit of a
// normal serverless function on any Netlify plan, and if the browser goes away the test simply stops.
import { randomUUID } from 'node:crypto'
import type {
  Limits,
  PageAnalysis,
  Phase,
  SafetyNote,
  TestConfig,
  TestEvent,
  TestReport,
  UmbracoInfo,
} from '../shared/types.ts'
import { detectUmbraco, discoverPages, fetchAsset, left, loadPage, type AssetCandidate } from './analyzer.ts'
import { RateLimiter, sleep, timedFetch } from './http.ts'
import { buildFindings, score } from './report.ts'
import { newLoadState, plannedSeconds, runChunk, summarise, type LoadState } from './runner.ts'
import {
  applyLimits,
  checkVerification,
  fetchRobotsText,
  parseRobots,
  parseTarget,
  UNVERIFIED_LIMITS,
} from './safety.ts'
import type { Store } from './store.ts'

export type Stage = 'preflight' | 'page' | 'warm' | 'assets' | 'umbraco' | 'discovery' | 'load' | 'report' | 'done'

export interface Job {
  id: string
  createdAt: number
  config: TestConfig
  eff: TestConfig
  verified: boolean
  limits: Limits
  stage: Stage
  /** Another step is running until this time; used to stop two tabs driving one test. */
  lockedUntil: number
  events: TestEvent[]
  notes: SafetyNote[]
  host: string
  robotsText: string
  robotsFound: boolean
  analysis: PageAnalysis | null
  html: string
  assetQueue: AssetCandidate[]
  umbraco: UmbracoInfo | null
  pages: string[]
  load: LoadState | null
}

/** Unverified sites must wait this long between tests. */
export const COOLDOWN_MS = 60_000
/** A test nobody has stepped for this long is treated as abandoned. */
export const ABANDONED_MS = 60_000
/** Time kept back at the end of each step for saving progress. */
const SAVE_MARGIN_MS = 1200
const MAX_HTML_CHARS = 1_000_000
const WARM_REPEATS = 4

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function createJob(config: TestConfig): Job {
  if (!config.permissionConfirmed) throw new HttpError(400, 'Please confirm you own the site or have permission to test it.')
  const target = parseTarget(config.url)
  return {
    id: `${Date.now()}-${randomUUID()}`,
    createdAt: Date.now(),
    config,
    eff: config,
    verified: false,
    limits: UNVERIFIED_LIMITS,
    stage: 'preflight',
    lockedUntil: 0,
    events: [],
    notes: [],
    host: target.host,
    robotsText: '',
    robotsFound: false,
    analysis: null,
    html: '',
    assetQueue: [],
    umbraco: null,
    pages: [],
    load: null,
  }
}

interface StepContext {
  store: Store
  /** How long this step may run. */
  budgetMs: number
}

/** Advance the job for up to `budgetMs`. Never throws for test failures; those become events. */
export async function step(job: Job, ctx: StepContext): Promise<void> {
  const deadline = Date.now() + ctx.budgetMs - SAVE_MARGIN_MS
  const emit = (e: TestEvent) => job.events.push(e)
  const phase = (p: Phase, message: string) => emit({ type: 'phase', phase: p, message })
  const note = (n: SafetyNote) => {
    job.notes.push(n)
    emit({ type: 'safety', note: n })
  }

  if (job.events.length === 0) phase('preflight', 'Checking the address, permissions and robots.txt')

  try {
    while (job.stage !== 'done' && Date.now() < deadline - 500) {
      if (job.stage !== 'report' && (await ctx.store.isStopRequested(job.id))) {
        if (job.load && !job.load.stopReason) job.load.stopReason = 'Stopped by you.'
        note({ level: 'warn', message: 'Stopped by you.' })
        job.stage = 'report'
      }
      const before = job.stage
      await runStage(job, deadline, ctx, { emit, phase, note })
      // Hand progress back to the browser after each load chunk so the charts update.
      if (before === 'load') break
    }
  } catch (err) {
    emit({ type: 'error', message: err instanceof Error ? err.message : String(err) })
    phase('failed', 'Test did not complete')
    job.stage = 'done'
  }
}

interface Emitters {
  emit: (e: TestEvent) => void
  phase: (p: Phase, message: string) => void
  note: (n: SafetyNote) => void
}

async function runStage(job: Job, deadline: number, ctx: StepContext, { emit, phase, note }: Emitters) {
  const eff = job.eff
  const analysisLimiter = new RateLimiter(Math.min(eff.maxRps, 4))
  const robots = parseRobots(job.robotsText, job.robotsFound)

  switch (job.stage) {
    case 'preflight': {
      const target = parseTarget(job.config.url)
      const verification = await checkVerification(target, left(deadline, 4000))
      note({ level: verification.verified ? 'info' : 'warn', message: verification.reason })
      job.verified = verification.verified
      job.limits = verification.limits

      if (!job.verified) {
        const last = await ctx.store.getLastRun(job.host)
        if (last && Date.now() - last < COOLDOWN_MS) {
          const wait = Math.ceil((COOLDOWN_MS - (Date.now() - last)) / 1000)
          throw new Error(`This site was tested moments ago. Please wait ${wait}s before testing it again (cool-down for unverified sites).`)
        }
      }

      const r = await fetchRobotsText(target.origin, left(deadline, 4000))
      job.robotsText = r.text
      job.robotsFound = r.found
      const rb = parseRobots(r.text, r.found)
      if (!r.found) note({ level: 'info', message: 'No robots.txt found; no crawl restrictions declared.' })
      if (!rb.isAllowed(target.pathname + target.search)) {
        if (!job.verified)
          throw new Error('robots.txt asks automated tools not to visit this address, so it will not be tested. Verify ownership to override.')
        note({ level: 'warn', message: 'robots.txt disallows this address; continuing because you verified ownership.' })
      }

      const limitNotes: SafetyNote[] = []
      job.eff = applyLimits(job.config, job.limits, limitNotes)
      limitNotes.forEach(note)
      if (rb.crawlDelaySec && !job.verified) {
        const rps = +(1 / rb.crawlDelaySec).toFixed(2)
        if (rps < job.eff.maxRps) {
          job.eff.maxRps = rps
          note({ level: 'warn', message: `robots.txt sets Crawl-delay: ${rb.crawlDelaySec}s, so requests are limited to ${rps}/second.` })
        }
      }
      if (job.eff.mode !== 'performance') {
        const planned = plannedSeconds(job.eff)
        if (planned > job.limits.maxTotalSec)
          note({ level: 'warn', message: `Traffic will stop after ${job.limits.maxTotalSec}s (the longest a test may run), not the ${planned}s these settings add up to.` })
        note({
          level: 'info',
          message: `Running at most ${job.eff.maxRps} requests/second with ${job.eff.virtualUsers} users. The test stops automatically if the site slows badly, errors, or returns 429/503.`,
        })
      }
      await ctx.store.setLastRun(job.host, Date.now())
      phase('analysis', 'Analysing the page, its files and headers')
      job.stage = 'page'
      return
    }

    case 'page': {
      const loaded = await loadPage(parseTarget(eff.url), analysisLimiter, deadline)
      job.analysis = loaded.analysis
      job.html = loaded.html.slice(0, MAX_HTML_CHARS)
      job.assetQueue = loaded.assetQueue
      job.stage = 'warm'
      return
    }

    case 'warm': {
      const a = job.analysis!
      const gap = Math.max(400, 1000 / eff.maxRps)
      // Always make at least one repeat per step so a short step budget still progresses.
      for (let done = 0; a.ttfbWarmMs.length < WARM_REPEATS && (done === 0 || deadline - Date.now() > 1500); done++) {
        await sleep(gap)
        const r = await timedFetch(a.finalUrl, { readBody: 'discard', timeoutMs: left(deadline, 8000) })
        if (r.status > 0) a.ttfbWarmMs.push(Math.round(r.ttfbMs))
        else a.ttfbWarmMs.push(Math.round(r.totalMs)) // count it so a dead page can't loop forever
      }
      if (a.ttfbWarmMs.length >= WARM_REPEATS) job.stage = 'assets'
      return
    }

    case 'assets': {
      const a = job.analysis!
      const origin = new URL(a.finalUrl).origin
      let started = 0
      const worker = async () => {
        // Start another file only if there's time for it, but always at least one per step.
        while (job.assetQueue.length && (started === 0 || deadline - Date.now() > 2500)) {
          started++
          const [url, type] = job.assetQueue.shift()!
          await analysisLimiter.take()
          a.assets.push(await fetchAsset(url, type, origin, Math.min(5000, Math.max(2000, deadline - Date.now()))))
        }
      }
      await Promise.all([worker(), worker(), worker()])
      if (!job.assetQueue.length) {
        a.assets.sort((x, y) => y.bytes - x.bytes)
        a.assetsTotalBytes = a.assets.reduce((n, x) => n + x.bytes, 0)
        job.stage = 'umbraco'
      }
      return
    }

    case 'umbraco': {
      job.umbraco = await detectUmbraco(job.analysis!, job.html, robots, analysisLimiter, left(deadline, 5000))
      emit({ type: 'analysis', analysis: job.analysis!, umbraco: job.umbraco })
      if (eff.mode === 'performance') {
        job.html = ''
        job.stage = 'report'
      } else {
        phase('discovery', 'Finding pages to spread the load across')
        job.stage = 'discovery'
      }
      return
    }

    case 'discovery': {
      const found = await discoverPages(job.analysis!, job.html, robots, eff.pagesToTest, analysisLimiter, deadline)
      job.pages = found.pages
      job.html = '' // no longer needed; keeps saved state small
      note({ level: 'info', message: `Testing ${job.pages.length} page${job.pages.length > 1 ? 's' : ''} found via ${found.source}.` })
      emit({ type: 'pages', pages: job.pages })
      job.load = newLoadState(eff, job.limits)
      phase('load', eff.mode === 'stress' ? 'Stepping up users to find the breaking point' : 'Running the load test')
      job.stage = 'load'
      return
    }

    case 'load': {
      const budgetSec = Math.floor((deadline - Date.now() - 1500) / 1000)
      if (budgetSec < 1) return
      const warm = [...job.analysis!.ttfbWarmMs].sort((x, y) => x - y)
      await runChunk(job.load!, {
        config: eff,
        pages: job.pages,
        limits: job.limits,
        baselineMs: warm[Math.floor(warm.length / 2)] ?? job.analysis!.ttfbColdMs,
        budgetSec,
        isStopRequested: () => ctx.store.isStopRequested(job.id),
        onTick: (point, t) =>
          emit({ type: 'tick', point, totalRequests: t.requests, totalErrors: t.errors, elapsedSec: t.elapsedSec, plannedSec: t.plannedSec }),
        onSafety: note,
      })
      if (job.load!.finished) job.stage = 'report'
      return
    }

    case 'report': {
      phase('report', 'Building recommendations')
      const load = job.load && job.load.samples.at.length ? summarise(job.load, job.pages) : null
      const findings = buildFindings(job.analysis, job.umbraco, load)
      const s = score(findings)
      const report: TestReport = {
        id: job.id,
        config: job.config,
        effectiveConfig: eff,
        verified: job.verified,
        limits: job.limits,
        analysis: job.analysis,
        umbraco: job.umbraco,
        pages: job.pages.length ? job.pages : job.analysis ? [job.analysis.finalUrl] : [],
        load,
        findings,
        score: s.score,
        grade: s.grade,
        safety: job.notes,
        finishedAt: new Date().toISOString(),
      }
      emit({ type: 'complete', report })
      phase('done', 'Finished')
      job.load = null // the report holds the results; drop raw samples
      job.stage = 'done'
      return
    }
  }
}
